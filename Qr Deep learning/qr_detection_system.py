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

class Cfg:
    CAM_W, CAM_H  = 1280, 720
    CAM_FPS       = 60
    ALIGN_THRESH  = 0.09
    ZONE_FRAC     = 0.25
    CONF_THRESH   = 0.35
    ALIGN_HOLD    = 0.8
    WIN           = "QR Detection System  —  Q to quit"

G   = (50,  255, 110)
OR  = (0,   160, 255)
YL  = (0,   220, 255)
CY  = (255, 215,   0)
GR  = (85,   85,  85)
BK  = (10,   10,  10)
WH  = (215, 215, 215)
RD  = (40,   40, 220)
EN  = (255, 200, 100)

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
    stage:   int   = 0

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
