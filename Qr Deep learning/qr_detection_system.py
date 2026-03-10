"""
╔══════════════════════════════════════════════════════════════════╗
║         QR CODE DEEP LEARNING DETECTION SYSTEM                  ║
║         Laptop Camera · Align · Alert · Decode                  ║
╠══════════════════════════════════════════════════════════════════╣
║  INSTALL:                                                        ║
║    pip install opencv-python numpy ultralytics torch             ║
║                                                                  ║
║  RUN:                                                            ║
║    python qr_detection_system.py                                 ║
║    python qr_detection_system.py --source 1   (ext camera)      ║
║    python qr_detection_system.py --weights qr_best.pt           ║
╚══════════════════════════════════════════════════════════════════╝
"""

import cv2
import numpy as np
import threading
import time
import math
import argparse
import sys
import os
from collections import deque
from dataclasses import dataclass
from typing import Optional, List
from enum import Enum, auto


# ═══════════════════════════════════════════════════════════════════
#  CONFIG
# ═══════════════════════════════════════════════════════════════════
class Cfg:
    CAM_W, CAM_H  = 1280, 720
    CAM_FPS       = 60
    ALIGN_THRESH  = 0.09          # ±9 % of frame = ALIGNED
    ZONE_FRAC     = 0.25          # center square size
    CONF_THRESH   = 0.35
    ALIGN_HOLD    = 0.8           # seconds to confirm lock
    WIN           = "QR Detection System  —  Q to quit"

# colours (BGR)
G   = (50,  255, 110)   # green
OR  = (0,   160, 255)   # orange
YL  = (0,   220, 255)   # yellow
CY  = (255, 215,   0)   # cyan
GR  = (85,   85,  85)   # gray
BK  = (10,   10,  10)   # black
WH  = (215, 215, 215)   # white
RD  = (40,   40, 220)   # red
EN  = (255, 200, 100)   # entering / stage-1


# ═══════════════════════════════════════════════════════════════════
#  STATE
# ═══════════════════════════════════════════════════════════════════
class State(Enum):
    IDLE     = auto()
    ENTERING = auto()
    DETECTED = auto()
    ALIGNING = auto()
    ALIGNED  = auto()
    COOLDOWN = auto()


@dataclass
class QRResult:
    found:   bool  = False
    x1: int  = 0;  y1: int = 0
    x2: int  = 0;  y2: int = 0
    cx: int  = 0;  cy: int = 0
    ox: float= 0.0; oy: float = 0.0
    conf:    float = 0.0
    text:    str   = ""
    aligned: bool  = False
    stage:   int   = 0   # 0=none 1=presence 2=decoded


# ═══════════════════════════════════════════════════════════════════
#  STAGE 1 — INSTANT PRESENCE DETECTOR
#  Fires the moment any QR finder pattern enters the camera
# ═══════════════════════════════════════════════════════════════════
def detect_presence(frame: np.ndarray) -> list:
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    H, W = gray.shape
    binary = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C,
        cv2.THRESH_BINARY_INV, 15, 8)
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, k)

    contours, hier = cv2.findContours(
        binary, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    if hier is None: return []
    hier = hier[0]

    cands = []
    for i, h in enumerate(hier):
        if h[3] == -1: continue
        if hier[h[3]][3] == -1: continue
        x, y, w, ht = cv2.boundingRect(contours[i])
        if w * ht < 30: continue
        if not (0.4 < w / max(ht, 1) < 2.4): continue
        cands.append({"cx": x+w//2, "cy": y+ht//2, "w": w, "h": ht})

    if not cands: return []

    used, regions = [False]*len(cands), []
    for i in range(len(cands)):
        if used[i]: continue
        grp = [cands[i]]; used[i] = True
        for j in range(i+1, len(cands)):
            if used[j]: continue
            dx = abs(cands[i]["cx"]-cands[j]["cx"])
            dy = abs(cands[i]["cy"]-cands[j]["cy"])
            ref = max(cands[i]["w"], cands[i]["h"])
            if math.sqrt(dx*dx+dy*dy) < ref*18:
                grp.append(cands[j]); used[j] = True
        if len(grp) < 2: continue

        cxs = [g["cx"] for g in grp]; cys = [g["cy"] for g in grp]
        ws  = [g["w"]  for g in grp]; hs  = [g["h"]  for g in grp]
        cx_ = int(np.mean(cxs)); cy_ = int(np.mean(cys))
        spread = max(max(cxs)-min(cxs), max(cys)-min(cys),
                     max(ws)*4, max(hs)*4)
        half = spread//2 + int(spread*0.35)
        regions.append({
            "x1": max(0,cx_-half), "y1": max(0,cy_-half),
            "x2": min(W,cx_+half), "y2": min(H,cy_+half),
            "cx": cx_, "cy": cy_,
            "fc":  min(3, len(grp)),
            "entering": len(grp) < 3,
        })
    return regions


# ═══════════════════════════════════════════════════════════════════
#  STAGE 2 — ASYNC FULL DECODER (background thread)
# ═══════════════════════════════════════════════════════════════════
class AsyncDecoder:
    def __init__(self, weights: Optional[str] = None):
        self.wechat = None
        try:
            self.wechat = cv2.wechat_qrcode_WeChatQRCode()
            print("✓ WeChatQR decoder loaded")
        except Exception:
            pass
        self.cv_qr = cv2.QRCodeDetector()

        self.yolo = None
        if weights and os.path.exists(weights):
            try:
                from ultralytics import YOLO
                self.yolo = YOLO(weights)
                self.yolo(np.zeros((416,416,3),np.uint8), verbose=False)
                print(f"✓ YOLO loaded: {weights}")
            except Exception as e:
                print(f"  YOLO error: {e}")

        self._q    = deque(maxlen=1)
        self._res  = QRResult()
        self._lock = threading.Lock()
        self._stop = False
        threading.Thread(target=self._worker, daemon=True).start()

    def _worker(self):
        while not self._stop:
            if not self._q: time.sleep(0.003); continue
            frame = self._q.pop()
            r = self._decode(frame)
            with self._lock: self._res = r

    def _decode(self, frame):
        H, W = frame.shape[:2]
        for v in self._variants(frame):
            pts_l, tx_l = [], []
            if self.wechat:
                try:
                    txs, pl = self.wechat.detectAndDecode(v)
                    for t, p in zip(txs, pl or []):
                        if p is not None and len(p)>0:
                            pts_l.append(p.astype(int).reshape(-1,2))
                            tx_l.append(t or "")
                except Exception: pass
            if not pts_l:
                try:
                    ok,txs,pl,_ = self.cv_qr.detectAndDecodeMulti(v)
                    if ok and pl is not None:
                        for t,p in zip(txs,pl):
                            pts_l.append(p.astype(int)); tx_l.append(t or "")
                except Exception: pass
            if not pts_l and self.yolo:
                try:
                    r = self.yolo(v, conf=Cfg.CONF_THRESH, verbose=False)
                    for b in r[0].boxes:
                        x1,y1,x2,y2 = map(int,b.xyxy[0].tolist())
                        pts_l.append(np.array([[x1,y1],[x2,y1],[x2,y2],[x1,y2]]))
                        tx_l.append("")
                except Exception: pass
            if pts_l:
                pts = pts_l[0]; text = tx_l[0]
                x1,y1 = pts.min(axis=0); x2,y2 = pts.max(axis=0)
                cx,cy = (x1+x2)//2,(y1+y2)//2
                ox=(cx-W/2)/(W/2); oy=(cy-H/2)/(H/2)
                return QRResult(True,int(x1),int(y1),int(x2),int(y2),
                                cx,cy,float(ox),float(oy),0.92,text,
                                abs(ox)<Cfg.ALIGN_THRESH and abs(oy)<Cfg.ALIGN_THRESH,2)
        return QRResult()

    def _variants(self, frame):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        vs   = [frame]
        clahe = cv2.createCLAHE(3.5,(8,8))
        vs.append(cv2.cvtColor(clahe.apply(gray),cv2.COLOR_GRAY2BGR))
        bl = cv2.GaussianBlur(frame,(0,0),1.5)
        vs.append(cv2.addWeighted(frame,2.2,bl,-1.2,0))
        if gray.mean()<100:
            lut=np.array([min(255,int((i/255)**(0.5)*255)) for i in range(256)],np.uint8)
            vs.append(cv2.LUT(frame,lut))
        _,th=cv2.threshold(gray,0,255,cv2.THRESH_BINARY+cv2.THRESH_OTSU)
        vs.append(cv2.cvtColor(th,cv2.COLOR_GRAY2BGR))
        return vs

    def submit(self, f): self._q.append(f)
    def get(self):
        with self._lock: return QRResult(**vars(self._res))
    def stop(self): self._stop = True


# ═══════════════════════════════════════════════════════════════════
#  OVERLAY RENDERER
# ═══════════════════════════════════════════════════════════════════
def _put(img, txt, pos, sc=0.55, col=WH, th=1):
    cv2.putText(img,txt,pos,cv2.FONT_HERSHEY_SIMPLEX,sc,col,th,cv2.LINE_AA)

def _pill(img, txt, cx, cy, col, sc=0.68):
    (tw,th2),_=cv2.getTextSize(txt,cv2.FONT_HERSHEY_DUPLEX,sc,2)
    x1=cx-tw//2-12; y1=cy-th2//2-8; x2=cx+tw//2+12; y2=cy+th2//2+8
    cv2.rectangle(img,(x1,y1),(x2,y2),BK,-1)
    cv2.rectangle(img,(x1,y1),(x2,y2),col,1)
    cv2.putText(img,txt,(cx-tw//2,cy+th2//2-1),cv2.FONT_HERSHEY_DUPLEX,sc,col,2,cv2.LINE_AA)

def draw_corners(img,cx,cy,half,col,arm=None,th=3):
    arm=arm or half//3
    for dx,dy in [(-1,-1),(1,-1),(-1,1),(1,1)]:
        px=cx+dx*half; py=cy+dy*half
        cv2.line(img,(px,py),(px+dx*arm,py),col,th,cv2.LINE_AA)
        cv2.line(img,(px,py),(px,py+dy*arm),col,th,cv2.LINE_AA)

def dashed_rect(img,x1,y1,x2,y2,col,dash=14,th=1):
    for i in range(x1,x2,dash*2):
        cv2.line(img,(i,y1),(min(i+dash,x2),y1),col,th)
        cv2.line(img,(i,y2),(min(i+dash,x2),y2),col,th)
    for i in range(y1,y2,dash*2):
        cv2.line(img,(x1,i),(x1,min(i+dash,y2)),col,th)
        cv2.line(img,(x2,i),(x2,min(i+dash,y2)),col,th)


class Renderer:
    def __init__(self): self._apct = 0.0
    def set_apct(self, v): self._apct = v

    def render(self, frame, presence, qr, state, alert_count,
               history, fps):
        out = frame.copy()
        H,W = out.shape[:2]
        cx_f,cy_f = W//2,H//2
        half = int(min(W,H)*Cfg.ZONE_FRAC)
        t    = time.time()

        # zone colour
        zc = (G  if state in (State.ALIGNED, State.COOLDOWN) else
              OR  if state == State.ALIGNING  else
              YL  if state == State.DETECTED  else
              EN  if state == State.ENTERING  else GR)

        # ── Scanline (idle) ───────────────────────────────────
        if state == State.IDLE:
            sy = int(cy_f + math.sin(t*1.8)*half*0.7)
            cv2.line(out,(cx_f-half,sy),(cx_f+half,sy),(40,60,60),1)

        # ── Zone dashed border ────────────────────────────────
        dashed_rect(out,cx_f-half,cy_f-half,cx_f+half,cy_f+half,
                    (*zc,90),dash=12,th=1)

        # ── Corner brackets ───────────────────────────────────
        draw_corners(out,cx_f,cy_f,half,zc,th=3)

        # ── Crosshair ─────────────────────────────────────────
        cv2.line(out,(cx_f-18,cy_f),(cx_f+18,cy_f),zc,1,cv2.LINE_AA)
        cv2.line(out,(cx_f,cy_f-18),(cx_f,cy_f+18),zc,1,cv2.LINE_AA)
        cv2.circle(out,(cx_f,cy_f),3,zc,-1)

        # ── Pulse rings (aligned) ─────────────────────────────
        if state in (State.ALIGNED, State.COOLDOWN):
            for i in range(3):
                r = int(half*(1.0+0.16*math.sin(t*5+i*0.9)))
                ov = out.copy()
                cv2.circle(ov,(cx_f,cy_f),r,G,1)
                out = cv2.addWeighted(out,0.82,ov,0.18,0)

        # ── Hold arc (aligning) ───────────────────────────────
        if state == State.ALIGNING and self._apct > 0:
            ang = int(360*self._apct)
            cv2.ellipse(out,(cx_f,cy_f),(half+10,half+10),
                        -90,0,ang,OR,3,cv2.LINE_AA)

        # ── Stage-1 presence boxes ────────────────────────────
        for p in presence:
            col = EN if p["entering"] else YL
            dashed_rect(out,p["x1"],p["y1"],p["x2"],p["y2"],col,th=2)
            cv2.circle(out,(p["cx"],p["cy"]),5,col,-1)
            _put(out,f"{p['fc']}/3 patterns",(p["x1"],p["y1"]-9),0.44,col)

        # ── Stage-2 decoded QR box ────────────────────────────
        if qr.stage==2 and qr.found:
            bc = G if qr.aligned else OR
            cv2.rectangle(out,(qr.x1,qr.y1),(qr.x2,qr.y2),bc,2,cv2.LINE_AA)
            s = max((qr.x2-qr.x1)//6,8)
            for ex,ey,sdx,sdy in [(qr.x1,qr.y1,1,1),(qr.x2,qr.y1,-1,1),
                                   (qr.x1,qr.y2,1,-1),(qr.x2,qr.y2,-1,-1)]:
                cv2.line(out,(ex,ey),(ex+sdx*s,ey),bc,2,cv2.LINE_AA)
                cv2.line(out,(ex,ey),(ex,ey+sdy*s),bc,2,cv2.LINE_AA)
            cv2.circle(out,(qr.cx,qr.cy),5,bc,-1)

            # direction arrow
            if not qr.aligned:
                nm=max(abs(qr.ox),abs(qr.oy),1e-6)
                ax_=int(cx_f+qr.ox/nm*65); ay_=int(cy_f+qr.oy/nm*65)
                cv2.arrowedLine(out,(cx_f,cy_f),(ax_,ay_),OR,2,
                                tipLength=0.3,line_type=cv2.LINE_AA)

        # ── Alert flash ───────────────────────────────────────
        if state == State.ALIGNED:
            fa = 0.20*abs(math.sin(t*10))
            ov = out.copy(); ov[:]=(40,200,80)
            out = cv2.addWeighted(out,1-fa,ov,fa,0)

        # ── Decoded data label ────────────────────────────────
        if qr.text:
            pw = min(W-20, 580); ph = 56
            px_ = max(10, cx_f-pw//2)
            ov  = out.copy()
            cv2.rectangle(ov,(px_,H-115),(px_+pw,H-62),BK,-1)
            out = cv2.addWeighted(out,0.35,ov,0.65,0)
            cv2.rectangle(out,(px_,H-115),(px_+pw,H-62),CY,1)
            _put(out,"QR DATA",(px_+10,H-97),0.42,CY)
            disp = qr.text if len(qr.text)<54 else qr.text[:51]+"…"
            _put(out,disp,(px_+10,H-74),0.58,WH,1)

        # ── Alert history (right side) ────────────────────────
        if history:
            px_=W-244; py_=80
            ov=out.copy()
            cv2.rectangle(ov,(px_-8,py_-8),(W-8,py_+len(history)*38+8),BK,-1)
            out=cv2.addWeighted(out,0.28,ov,0.72,0)
            _put(out,"EVENT LOG",(px_,py_-2),0.42,GR)
            for i,e in enumerate(history):
                cy_=py_+20+i*36
                col=G if i==0 else (50,80,50)
                _put(out,f"#{e['id']} {e['time']}",(px_,cy_),0.42,col)
                txt=e["data"][:28]+"…" if len(e["data"])>28 else e["data"]
                _put(out,txt,(px_,cy_+16),0.38,(100,150,100))

        # ── Stage indicators (left) ───────────────────────────
        for si,(lbl,active,col) in enumerate([
            ("PRESENCE", bool(presence),              EN),
            ("DECODED",  qr.stage==2,                 YL),
            ("ALIGNED",  state in (State.ALIGNED,
                                   State.COOLDOWN),   G),
        ]):
            y_=32+si*28
            dc=col if active else (35,35,35)
            cv2.circle(out,(20,y_-4),6,dc,-1,cv2.LINE_AA)
            _put(out,lbl,(32,y_),0.42,col if active else (45,45,45))

        # ── Status banner ─────────────────────────────────────
        banner={
            State.IDLE:     ("  SCANNING — SHOW QR CODE  ",          GR),
            State.ENTERING: ("  ⚡  QR ENTERING FRAME     ",          EN),
            State.DETECTED: ("  QR DETECTED — ALIGN TO SQUARE  ",    YL),
            State.ALIGNING: ("  HOLD STEADY — LOCKING...  ",         OR),
            State.ALIGNED:  ("  ✓  ALIGNED — CODE DECODED  ",        G),
            State.COOLDOWN: ("  ✓  ALIGNED — CODE DECODED  ",        G),
        }
        msg,mc=banner.get(state,("",GR))
        _pill(out,msg,cx_f,H-32,mc)

        # ── FPS + HUD ──────────────────────────────────────────
        fc=G if fps>=24 else (OR if fps>=14 else RD)
        _put(out,f"FPS {fps:4.1f}",(8,28),0.62,fc,2)
        _put(out,f"ALERTS:{alert_count}",(8,52),0.44,GR)
        _put(out,"Q=quit  S=snap",(8,H-20),0.40,GR)
        return out


# ═══════════════════════════════════════════════════════════════════
#  ALERT
# ═══════════════════════════════════════════════════════════════════
class Alert:
    def __init__(self):
        self.count   = 0
        self.history = []
        self._last   = 0.0
        self._end    = 0.0

    def trigger(self, qr: QRResult):
        now=time.time()
        if now-self._last<2.0: return
        self._last=now; self._end=now+1.5; self.count+=1
        e={"id":self.count,"time":time.strftime("%H:%M:%S"),
           "data": qr.text or "(no data)"}
        self.history.insert(0,e)
        if len(self.history)>5: self.history.pop()
        print("\n"+"═"*56)
        print(f"  ✓  ALIGNMENT CONFIRMED  #{self.count}")
        print(f"  Time : {e['time']}")
        print(f"  Data : {e['data']}")
        print(f"  Offset: ({qr.ox:+.3f}, {qr.oy:+.3f})")
        print("═"*56+"\n")
        print("\a",end="",flush=True)

    @property
    def active(self): return time.time()<self._end


# ═══════════════════════════════════════════════════════════════════
#  MAIN SYSTEM
# ═══════════════════════════════════════════════════════════════════
class QRSystem:
    def __init__(self, source=0, weights=None):
        self.cap=cv2.VideoCapture(
            source,
            cv2.CAP_DSHOW if source==0 and sys.platform=="win32"
            else cv2.CAP_ANY)
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH,  Cfg.CAM_W)
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, Cfg.CAM_H)
        self.cap.set(cv2.CAP_PROP_FPS,          Cfg.CAM_FPS)
        self.cap.set(cv2.CAP_PROP_BUFFERSIZE,   1)
        self.cap.set(cv2.CAP_PROP_AUTOFOCUS,    1)
        for _ in range(6): self.cap.read()

        self.decoder  = AsyncDecoder(weights)
        self.alert    = Alert()
        self.renderer = Renderer()

        self.state     = State.IDLE
        self._astart   = None
        self._cooldown = 0.0

        self._frame    = None
        self._flock    = threading.Lock()
        self._stop     = False
        threading.Thread(target=self._reader, daemon=True).start()

        self._fps=0.0; self._fcnt=0; self._ftimer=time.time()
        self._fn=0

    def _reader(self):
        while not self._stop:
            ret,f=self.cap.read()
            if ret:
                with self._flock: self._frame=f

    def _get(self):
        with self._flock:
            return self._frame.copy() if self._frame is not None else None

    def _update_state(self, presence, qr):
        now=time.time()
        if self.state==State.COOLDOWN and now>self._cooldown:
            self.state=State.IDLE

        if not presence and not qr.found:
            if self.state!=State.COOLDOWN:
                self.state=State.IDLE
            self._astart=None; return

        if presence and not qr.found:
            self.state=(State.ENTERING
                        if any(p["entering"] for p in presence)
                        else State.DETECTED)
            self._astart=None; return

        if qr.found and not qr.aligned:
            self.state=State.DETECTED
            self._astart=None; return

        if qr.found and qr.aligned:
            if self._astart is None:
                self._astart=now; self.state=State.ALIGNING
            elapsed=now-self._astart
            self.renderer.set_apct(min(elapsed/Cfg.ALIGN_HOLD,1.0))
            if elapsed>=Cfg.ALIGN_HOLD:
                if self.state!=State.ALIGNED:
                    self.state=State.ALIGNED
                    self.alert.trigger(qr)
                    self._cooldown=now+3.0
                    threading.Timer(
                        1.5,lambda:setattr(self,"state",State.COOLDOWN)
                    ).start()
            else:
                self.state=State.ALIGNING

    def run(self):
        print("\n"+"═"*56)
        print("  QR DETECTION SYSTEM — READY")
        print("═"*56)
        print("  Hold a QR code in front of the camera.")
        print("  Move it into the target square.")
        print("  Alert fires when alignment is confirmed.\n")

        while self._get() is None: time.sleep(0.05)

        while True:
            frame=self._get()
            if frame is None: continue
            self._fn+=1

            presence=detect_presence(frame)
            if self._fn%2==0: self.decoder.submit(frame)
            qr=self.decoder.get()

            self._update_state(presence,qr)

            self._fcnt+=1
            if time.time()-self._ftimer>=0.5:
                self._fps=self._fcnt/(time.time()-self._ftimer)
                self._fcnt=0; self._ftimer=time.time()

            display=self.renderer.render(
                frame,presence,qr,self.state,
                self.alert.count,self.alert.history,self._fps)

            cv2.imshow(Cfg.WIN,display)
            key=cv2.waitKey(1)&0xFF
            if key==ord("q"): break
            elif key==ord("s"):
                fn=f"snap_{int(time.time())}.jpg"
                cv2.imwrite(fn,display)
                print(f"[SNAP] {fn}")

        self._stop=True
        self.decoder.stop()
        self.cap.release()
        cv2.destroyAllWindows()
        print(f"\n[DONE] Total alerts: {self.alert.count}")


# ═══════════════════════════════════════════════════════════════════
#  ENTRY
# ═══════════════════════════════════════════════════════════════════
if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("--source",  type=int, default=0)
    ap.add_argument("--weights", type=str, default=None)
    args=ap.parse_args()
    QRSystem(source=args.source,weights=args.weights).run()
