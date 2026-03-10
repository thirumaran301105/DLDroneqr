import { useState, useEffect, useRef, useCallback } from "react";

/* ═══════════════════════════════════════════════════════════════
   QR DETECTION SYSTEM — COMPLETE UI
   Live simulation of the Python backend
   ═══════════════════════════════════════════════════════════════ */

// ── helpers ────────────────────────────────────────────────────
const lerp = (a, b, t) => a + (b - a) * Math.min(Math.max(t, 0), 1);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist2 = (x, y) => Math.sqrt(x * x + y * y);

const QR_TEXTS = [
  "LANDING-PAD-ALPHA", "TARGET-ZONE-01",
  "https://drone.mission/pad42", "MARKER-CHECKPOINT-7",
  "DROP-ZONE-BRAVO", "MISSION-TARGET-007",
  "BASE-STATION-NORTH", "ASSET-ID-QR-2024",
];

// ── QR icon ────────────────────────────────────────────────────
function QRIcon({ size = 40, color = "#fff", opacity = 1 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" opacity={opacity}>
      <rect x="2"  y="2"  width="18" height="18" rx="2" stroke={color} strokeWidth="2.5"/>
      <rect x="7"  y="7"  width="8"  height="8"  fill={color}/>
      <rect x="28" y="2"  width="18" height="18" rx="2" stroke={color} strokeWidth="2.5"/>
      <rect x="33" y="7"  width="8"  height="8"  fill={color}/>
      <rect x="2"  y="28" width="18" height="18" rx="2" stroke={color} strokeWidth="2.5"/>
      <rect x="7"  y="33" width="8"  height="8"  fill={color}/>
      <line x1="28" y1="28" x2="36" y2="28" stroke={color} strokeWidth="2.5"/>
      <line x1="28" y1="28" x2="28" y2="36" stroke={color} strokeWidth="2.5"/>
      <line x1="36" y1="36" x2="46" y2="36" stroke={color} strokeWidth="2.5"/>
      <line x1="46" y1="28" x2="46" y2="46" stroke={color} strokeWidth="2.5"/>
      <line x1="36" y1="46" x2="46" y2="46" stroke={color} strokeWidth="2.5"/>
      <rect x="36" y="28" width="5" height="5" fill={color}/>
      <rect x="28" y="36" width="5" height="5" fill={color}/>
    </svg>
  );
}

// ── corner brackets ────────────────────────────────────────────
function Brackets({ cx, cy, half, color, thick = 2.5, arm, glow }) {
  const a = arm ?? half * 0.28;
  const corners = [
    { px: cx - half, py: cy - half, dx: 1,  dy: 1  },
    { px: cx + half, py: cy - half, dx: -1, dy: 1  },
    { px: cx - half, py: cy + half, dx: 1,  dy: -1 },
    { px: cx + half, py: cy + half, dx: -1, dy: -1 },
  ];
  const filter = glow ? `drop-shadow(0 0 5px ${color})` : undefined;
  return (
    <g filter={filter}>
      {corners.map(({ px, py, dx, dy }, i) => (
        <g key={i}>
          <line x1={px} y1={py} x2={px + dx * a} y2={py}
            stroke={color} strokeWidth={thick} strokeLinecap="round"/>
          <line x1={px} y1={py} x2={px} y2={py + dy * a}
            stroke={color} strokeWidth={thick} strokeLinecap="round"/>
        </g>
      ))}
    </g>
  );
}

// ── dashed rect ────────────────────────────────────────────────
function DashedRect({ x1, y1, x2, y2, color, dash = 12 }) {
  const segs = [];
  for (let i = x1; i < x2; i += dash * 2)
    segs.push(<line key={`t${i}`} x1={i} y1={y1} x2={Math.min(i+dash,x2)} y2={y1} stroke={color} strokeWidth="1.5"/>);
  for (let i = x1; i < x2; i += dash * 2)
    segs.push(<line key={`b${i}`} x1={i} y1={y2} x2={Math.min(i+dash,x2)} y2={y2} stroke={color} strokeWidth="1.5"/>);
  for (let i = y1; i < y2; i += dash * 2)
    segs.push(<line key={`l${i}`} x1={x1} y1={i} x2={x1} y2={Math.min(i+dash,y2)} stroke={color} strokeWidth="1.5"/>);
  for (let i = y1; i < y2; i += dash * 2)
    segs.push(<line key={`r${i}`} x1={x2} y1={i} x2={x2} y2={Math.min(i+dash,y2)} stroke={color} strokeWidth="1.5"/>);
  return <g opacity="0.7">{segs}</g>;
}

// ── hold arc ───────────────────────────────────────────────────
function HoldArc({ cx, cy, r, pct }) {
  if (pct <= 0) return null;
  const angle = pct * 360;
  const rad   = (angle - 90) * Math.PI / 180;
  const ex    = cx + r * Math.cos(rad);
  const ey    = cy + r * Math.sin(rad);
  const laf   = angle > 180 ? 1 : 0;
  return (
    <path
      d={`M ${cx} ${cy - r} A ${r} ${r} 0 ${laf} 1 ${ex} ${ey}`}
      fill="none" stroke="#ffa726" strokeWidth="3" strokeLinecap="round"
      filter="drop-shadow(0 0 4px #ffa72688)"
    />
  );
}

// ── QR simulation hook ─────────────────────────────────────────
function useQRSim() {
  const [qr, setQR]     = useState({ x: 0, y: 0, visible: false, text: "" });
  const vel             = useRef({ vx: 0, vy: 0 });
  const textIdx         = useRef(0);
  const spawnTimer      = useRef(null);

  const spawn = useCallback(() => {
    const edge = Math.floor(Math.random() * 4);
    let sx, sy;
    if      (edge === 0) { sx = Math.random()*2-1; sy = -1.15; }
    else if (edge === 1) { sx =  1.15; sy = Math.random()*2-1; }
    else if (edge === 2) { sx = Math.random()*2-1; sy =  1.15; }
    else                 { sx = -1.15; sy = Math.random()*2-1; }

    const spd = 0.0035 + Math.random()*0.003;
    vel.current = {
      vx: -sx * spd + (Math.random()-0.5)*0.001,
      vy: -sy * spd + (Math.random()-0.5)*0.001,
    };
    textIdx.current = (textIdx.current + 1) % QR_TEXTS.length;
    setQR({ x: sx, y: sy, visible: true, text: QR_TEXTS[textIdx.current] });
  }, []);

  useEffect(() => {
    const schedule = () => {
      spawnTimer.current = setTimeout(spawn, 1500 + Math.random()*2500);
    };
    schedule();
    return () => clearTimeout(spawnTimer.current);
  }, [spawn]);

  useEffect(() => {
    let raf;
    const tick = () => {
      setQR(prev => {
        if (!prev.visible) return prev;
        let { x, y } = prev;
        let { vx, vy } = vel.current;
        const d = dist2(x, y);
        if (d < 0.18) {
          vx *= 0.96; vy *= 0.96;
          vx += (Math.random()-0.5)*0.0003;
          vy += (Math.random()-0.5)*0.0003;
        }
        x = clamp(x + vx, -1.15, 1.15);
        y = clamp(y + vy, -1.15, 1.15);
        vel.current = { vx, vy };
        if (Math.abs(x) > 1.08 || Math.abs(y) > 1.08) {
          setTimeout(spawn, 1200 + Math.random()*2000);
          return { ...prev, visible: false };
        }
        return { ...prev, x, y };
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spawn]);

  return qr;
}

// ── offset meter ───────────────────────────────────────────────
function OffsetMeter({ label, value, active }) {
  const pct   = ((value + 1) / 2) * 100;
  const color = Math.abs(value) < 0.09 ? "#00ff78" : "#ffa726";
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display:"flex", justifyContent:"space-between",
                    fontSize:10, marginBottom:4, fontFamily:"'Share Tech Mono',monospace" }}>
        <span style={{ color:"#546e7a", letterSpacing:1 }}>{label}-AXIS</span>
        <span style={{ color: active ? color : "#263238" }}>
          {active ? (value>=0?"+":"")+value.toFixed(3) : "—"}
        </span>
      </div>
      <div style={{ height:5, background:"#0d1e26", borderRadius:3, position:"relative" }}>
        <div style={{
          position:"absolute", left:"50%", top:0,
          width:1, height:"100%", background:"#1e3040",
        }}/>
        {active && (
          <div style={{
            position:"absolute",
            left:`${Math.min(pct,50)}%`,
            width:`${Math.abs(pct-50)}%`,
            height:"100%", background:color, borderRadius:3,
            transition:"all 0.08s",
            boxShadow:`0 0 6px ${color}88`,
          }}/>
        )}
      </div>
    </div>
  );
}

// ── stage dot ──────────────────────────────────────────────────
function StageDot({ label, active, color, desc }) {
  return (
    <div style={{ display:"flex", alignItems:"flex-start", gap:10, marginBottom:10 }}>
      <div style={{
        width:9, height:9, borderRadius:"50%", marginTop:2, flexShrink:0,
        background: active ? color : "#1e2a30",
        boxShadow: active ? `0 0 10px ${color}` : "none",
        transition:"all 0.3s",
        animation: active ? "pulse 1.2s infinite" : "none",
      }}/>
      <div>
        <div style={{ fontSize:10, color: active ? color : "#37474f",
                      letterSpacing:1.5, fontFamily:"'Share Tech Mono',monospace" }}>
          {label}
        </div>
        <div style={{ fontSize:9, color:"#263238", marginTop:2 }}>{desc}</div>
      </div>
    </div>
  );
}

// ── main ───────────────────────────────────────────────────────
export default function App() {
  const qr          = useQRSim();
  const tickRef     = useRef(0);
  const [tick, setTick] = useState(0);
  const [fps, setFps]   = useState(30);
  const fpsCount    = useRef(0);
  const fpsTimer    = useRef(performance.now());

  // smooth QR position
  const sx = useRef(0); const sy = useRef(0);

  // state machine
  const [status, setStatus]       = useState("IDLE");  // IDLE|ENTERING|DETECTED|ALIGNING|ALIGNED|COOLDOWN
  const [alignPct, setAlignPct]   = useState(0);
  const [alertLog, setAlertLog]   = useState([]);
  const [alertFlash, setAlertFlash] = useState(false);
  const alignStart  = useRef(null);
  const wasAligned  = useRef(false);
  const alertCount  = useRef(0);
  const cooldownEnd = useRef(0);

  const ALIGN_T  = 0.09;
  const HALF     = 44; // zone half-size in SVG units
  const VB       = 220;
  const CX = VB/2; const CY = VB/2;

  // animation loop
  useEffect(() => {
    let raf;
    const loop = () => {
      tickRef.current++;
      sx.current = lerp(sx.current, qr.visible ? qr.x : sx.current, 0.07);
      sy.current = lerp(sy.current, qr.visible ? qr.y : sy.current, 0.07);
      setTick(tickRef.current);
      fpsCount.current++;
      const now = performance.now();
      if (now - fpsTimer.current > 800) {
        setFps(Math.round(fpsCount.current / ((now - fpsTimer.current) / 1000)));
        fpsCount.current = 0; fpsTimer.current = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [qr]);

  // state machine
  useEffect(() => {
    const now = Date.now();
    const ox  = sx.current;
    const oy  = sy.current;
    const isVisible  = qr.visible;
    const entering   = isVisible && dist2(ox, oy) > 0.6;
    const detected   = isVisible && !entering;
    const aligned    = detected && dist2(ox, oy) < ALIGN_T;

    if (status === "COOLDOWN" && now > cooldownEnd.current) {
      setStatus("IDLE"); return;
    }
    if (status === "ALIGNED") return;

    if (!isVisible) {
      if (status !== "COOLDOWN") setStatus("IDLE");
      alignStart.current = null; wasAligned.current = false;
      setAlignPct(0); return;
    }
    if (entering) { setStatus("ENTERING"); alignStart.current=null; return; }
    if (detected && !aligned) { setStatus("DETECTED"); alignStart.current=null; setAlignPct(0); return; }
    if (aligned) {
      if (!alignStart.current) alignStart.current = now;
      const elapsed = (now - alignStart.current) / 800;
      setAlignPct(Math.min(elapsed, 1));
      if (elapsed >= 1 && !wasAligned.current) {
        wasAligned.current = true;
        alertCount.current++;
        setStatus("ALIGNED");
        setAlertFlash(true);
        setAlertLog(l => [{
          id: alertCount.current,
          time: new Date().toLocaleTimeString(),
          data: qr.text,
        }, ...l].slice(0, 5));
        setTimeout(() => setAlertFlash(false), 1200);
        cooldownEnd.current = now + 3200;
        setTimeout(() => {
          wasAligned.current = false;
          alignStart.current = null;
          setStatus("COOLDOWN");
          setAlignPct(0);
        }, 1600);
      } else if (elapsed < 1) {
        setStatus("ALIGNING");
      }
    }
  }, [tick, qr, status]);

  // derived values
  const t    = tickRef.current / 60;
  const ox   = sx.current;
  const oy   = sy.current;
  const qx   = CX + ox * 82;
  const qy   = CY + oy * 82;
  const qSz  = 36;

  const isVisible  = qr.visible;
  const entering   = isVisible && dist2(ox, oy) > 0.6;
  const decoded    = isVisible && !entering;
  const aligned    = status === "ALIGNED" || status === "COOLDOWN";
  const aligning   = status === "ALIGNING";

  const zoneColor  = (aligned||aligning)  ? "#00ff78"
                   : status==="DETECTED"  ? "#ffd740"
                   : status==="ENTERING"  ? "#64b5f6"
                   : "#37474f";

  const bannerMap = {
    IDLE:     ["SCANNING — SHOW QR CODE TO CAMERA", "#546e7a"],
    ENTERING: ["⚡  QR ENTERING FRAME",              "#64b5f6"],
    DETECTED: ["QR DETECTED — ALIGN TO SQUARE",     "#ffd740"],
    ALIGNING: ["HOLD STEADY — LOCKING...",           "#ffa726"],
    ALIGNED:  ["✓  ALIGNED — CODE DECODED",         "#00ff78"],
    COOLDOWN: ["✓  ALIGNED — CODE DECODED",         "#00ff78"],
  };
  const [bannerTxt, bannerClr] = bannerMap[status] || bannerMap.IDLE;

  const pulseR = HALF * (1 + 0.09 * Math.sin(t * 5));

  return (
    <div style={{
      minHeight:"100vh", background:"#060b0f",
      display:"flex", flexDirection:"column",
      alignItems:"center", justifyContent:"center",
      padding:"20px 16px", gap:0,
      fontFamily:"'Share Tech Mono', monospace",
      position:"relative", overflow:"hidden",
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=Orbitron:wght@700;900&display=swap');
        @keyframes pulse     { 0%,100%{opacity:1} 50%{opacity:0.25} }
        @keyframes scanline  { 0%{transform:translateY(-100%)} 100%{transform:translateY(300%)} }
        @keyframes flashGreen{ 0%,100%{opacity:0} 25%,75%{opacity:1} }
        @keyframes slideIn   { from{opacity:0;transform:translateX(20px)} to{opacity:1;transform:none} }
        @keyframes fadeIn    { from{opacity:0} to{opacity:1} }
        * { box-sizing:border-box; margin:0; padding:0; }
      `}</style>

      {/* Grid bg */}
      <svg style={{ position:"fixed", inset:0, width:"100%", height:"100%",
                    opacity:0.035, pointerEvents:"none" }}>
        <defs>
          <pattern id="g" width="44" height="44" patternUnits="userSpaceOnUse">
            <path d="M44 0L0 0 0 44" fill="none" stroke="#4fc3f7" strokeWidth="0.5"/>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#g)"/>
      </svg>

      {/* Alert flash */}
      {alertFlash && (
        <div style={{
          position:"fixed", inset:0, background:"rgba(0,255,100,0.07)",
          animation:"flashGreen 1.2s ease-out", pointerEvents:"none", zIndex:99,
        }}/>
      )}

      {/* ── Title ─────────────────────────────────────────── */}
      <div style={{ textAlign:"center", marginBottom:22, zIndex:1 }}>
        <div style={{ fontSize:9, color:"#263238", letterSpacing:6, marginBottom:6 }}>
          DEEP LEARNING · LAPTOP CAMERA · REAL-TIME
        </div>
        <div style={{
          fontFamily:"'Orbitron',monospace", fontWeight:900,
          fontSize:20, color:"#eceff1", letterSpacing:4,
        }}>
          QR DETECTION &amp; ALIGNMENT SYSTEM
        </div>
      </div>

      {/* ── Main layout ───────────────────────────────────── */}
      <div style={{ display:"flex", gap:18, alignItems:"flex-start",
                    zIndex:1, width:"100%", maxWidth:840, justifyContent:"center" }}>

        {/* ── Camera view ────────────────────────────────── */}
        <div style={{
          width:300, flexShrink:0,
          background:"#b8b0a0",
          border:`2px solid ${aligned ? "#00ff7890" : "#8a8070"}`,
          borderRadius:6, position:"relative", overflow:"hidden",
          boxShadow: aligned ? "0 0 50px #00ff7830, 0 8px 32px #0008"
                             : "0 10px 40px #0008",
          transition:"border-color 0.5s, box-shadow 0.5s",
        }}>
          {/* Scanline sweep */}
          <div style={{
            position:"absolute", left:0, right:0, height:100,
            background:"linear-gradient(transparent,rgba(255,255,255,0.12),transparent)",
            animation:"scanline 6s linear infinite", pointerEvents:"none", zIndex:3,
          }}/>

          {/* SVG camera feed */}
          <svg viewBox={`0 0 ${VB} ${VB}`}
               style={{ display:"block", width:"100%", aspectRatio:"1" }}>
            <defs>
              {/* Realistic room background gradient */}
              <linearGradient id="roomGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%"   stopColor="#c8bfb0"/>
                <stop offset="45%"  stopColor="#b8b0a2"/>
                <stop offset="100%" stopColor="#7a7060"/>
              </linearGradient>
              {/* Floor gradient */}
              <linearGradient id="floorGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%"   stopColor="#9a9080"/>
                <stop offset="100%" stopColor="#6a6050"/>
              </linearGradient>
              {/* Table surface */}
              <linearGradient id="tableGrad" x1="0" y1="0" x2="0.2" y2="1">
                <stop offset="0%"   stopColor="#d4a96a"/>
                <stop offset="100%" stopColor="#a07840"/>
              </linearGradient>
              {/* Soft light from above */}
              <radialGradient id="roomLight" cx="50%" cy="20%" r="60%">
                <stop offset="0%"   stopColor="rgba(255,245,220,0.35)"/>
                <stop offset="100%" stopColor="rgba(0,0,0,0)"/>
              </radialGradient>
              {/* Vignette */}
              <radialGradient id="vig" cx="50%" cy="50%" r="72%">
                <stop offset="0%"   stopColor="transparent"/>
                <stop offset="100%" stopColor="rgba(0,0,0,0.42)"/>
              </radialGradient>
              {/* QR white paper */}
              <filter id="paperShadow" x="-10%" y="-10%" width="120%" height="120%">
                <feDropShadow dx="1" dy="2" stdDeviation="3" floodOpacity="0.35"/>
              </filter>
            </defs>

            {/* ── Room background ── */}
            {/* Wall */}
            <rect width={VB} height={VB*0.62} fill="url(#roomGrad)"/>
            {/* Floor */}
            <rect y={VB*0.62} width={VB} height={VB*0.38} fill="url(#floorGrad)"/>
            {/* Wall / floor perspective line */}
            <line x1="0" y1={VB*0.62} x2={VB} y2={VB*0.62} stroke="#8a8070" strokeWidth="1"/>

            {/* Wall texture — subtle horizontal bands */}
            {[0.1,0.2,0.3,0.4,0.5,0.6].map((f,i)=>(
              <line key={i} x1="0" y1={VB*f} x2={VB} y2={VB*f}
                stroke="rgba(0,0,0,0.04)" strokeWidth="1"/>
            ))}

            {/* Table surface in lower portion */}
            <rect x="0" y={VB*0.68} width={VB} height={VB*0.15}
              fill="url(#tableGrad)" opacity="0.9"/>
            <rect x="0" y={VB*0.66} width={VB} height={VB*0.04}
              fill="#b08050" opacity="0.7"/>

            {/* Light reflection on table */}
            <ellipse cx={CX} cy={VB*0.72} rx={VB*0.3} ry={VB*0.04}
              fill="rgba(255,240,200,0.18)"/>

            {/* Ambient light from above */}
            <rect width={VB} height={VB} fill="url(#roomLight)"/>

            {/* Subtle noise/grain texture overlay */}
            {[...Array(18)].map((_,i)=>(
              <rect key={i}
                x={Math.sin(i*37)*VB/2+VB/2} y={Math.cos(i*19)*VB/2+VB/2}
                width={Math.random()*3+1} height={Math.random()*3+1}
                fill="rgba(0,0,0,0.03)" rx="0.5"/>
            ))}

            {/* Scanline scan animation (idle) */}
            {status==="IDLE" && (
              <line
                x1={CX-HALF} y1={CY + HALF*0.7*Math.sin(t*1.8)}
                x2={CX+HALF} y2={CY + HALF*0.7*Math.sin(t*1.8)}
                stroke="rgba(100,180,255,0.25)" strokeWidth="1"/>
            )}

            {/* Zone outer dashed */}
            <DashedRect x1={CX-HALF} y1={CY-HALF} x2={CX+HALF} y2={CY+HALF}
              color={zoneColor}/>

            {/* Pulse rings (aligned) */}
            {(aligned) && [0,1,2].map(i => (
              <circle key={i} cx={CX} cy={CY}
                r={HALF*(1+0.15*Math.sin(t*5+i*1.1))}
                fill="none" stroke="#00ff78" strokeWidth="0.7"
                opacity={0.18+0.12*Math.sin(t*5+i*1.1)}/>
            ))}

            {/* Hold arc */}
            <HoldArc cx={CX} cy={CY} r={HALF+8} pct={alignPct}/>

            {/* Corner brackets */}
            <Brackets cx={CX} cy={CY} half={HALF} color={zoneColor}
              thick={aligned ? 3 : 2} glow={aligned}/>

            {/* Crosshair */}
            <line x1={CX-16} y1={CY} x2={CX+16} y2={CY}
              stroke={zoneColor} strokeWidth="0.9" opacity="0.8"/>
            <line x1={CX} y1={CY-16} x2={CX} y2={CY+16}
              stroke={zoneColor} strokeWidth="0.9" opacity="0.8"/>
            <circle cx={CX} cy={CY} r="2" fill={zoneColor} opacity="0.9"/>

            {/* Direction arrow */}
            {decoded && !aligned && !aligning && (() => {
              const nm = Math.max(Math.abs(ox), Math.abs(oy), 0.01);
              const ax = CX + (ox/nm)*26; const ay = CY + (oy/nm)*26;
              return (
                <line x1={CX} y1={CY} x2={ax} y2={ay}
                  stroke="#ffa726" strokeWidth="2"
                  markerEnd="url(#arrowhead)" opacity="0.75"/>
              );
            })()}
            <defs>
              <marker id="arrowhead" markerWidth="7" markerHeight="7"
                refX="3.5" refY="3.5" orient="auto">
                <path d="M0,0 L0,7 L7,3.5 z" fill="#ffa726"/>
              </marker>
            </defs>

            {/* Entering box (Stage 1) */}
            {entering && (
              <g>
                {/* Paper card with real QR appearance */}
                <rect x={qx-qSz/2-3} y={qy-qSz/2-3} width={qSz+6} height={qSz+6}
                  fill="white" rx="2" filter="url(#paperShadow)" opacity="0.95"/>
                {/* QR modules simulation */}
                {[
                  [0,0],[1,0],[2,0],[0,1],[2,1],[0,2],[1,2],[2,2],
                  [4,0],[5,0],[6,0],[4,1],[6,1],[4,2],[5,2],[6,2],
                  [0,4],[1,4],[2,4],[0,5],[2,5],[0,6],[1,6],[2,6],
                  [3,3],[4,4],[5,5],[3,5],[5,3],[4,6],[6,4],[6,6],[3,6],[6,3],
                ].map(([mx,my],i)=>{
                  const cell = qSz/8;
                  return <rect key={i}
                    x={qx-qSz/2+mx*cell+1} y={qy-qSz/2+my*cell+1}
                    width={cell-1} height={cell-1} fill="#111" rx="0.3"/>;
                })}
                <DashedRect x1={qx-qSz/2-5} y1={qy-qSz/2-5}
                             x2={qx+qSz/2+5} y2={qy+qSz/2+5}
                             color="#64b5f6" dash={8}/>
                <circle cx={qx} cy={qy} r="2.5" fill="#64b5f6" opacity="0.9"/>
              </g>
            )}

            {/* Detected / aligned QR (Stage 2) */}
            {decoded && (
              <g>
                {/* White paper card */}
                <rect x={qx-qSz/2-3} y={qy-qSz/2-3} width={qSz+6} height={qSz+6}
                  fill="white" rx="2" filter="url(#paperShadow)" opacity="0.97"/>
                {/* QR modules */}
                {[
                  [0,0],[1,0],[2,0],[0,1],[2,1],[0,2],[1,2],[2,2],
                  [4,0],[5,0],[6,0],[4,1],[6,1],[4,2],[5,2],[6,2],
                  [0,4],[1,4],[2,4],[0,5],[2,5],[0,6],[1,6],[2,6],
                  [3,3],[4,4],[5,5],[3,5],[5,3],[4,6],[6,4],[6,6],[3,6],[6,3],
                  [3,4],[4,3],[5,4],[4,5],
                ].map(([mx,my],i)=>{
                  const cell = qSz/8;
                  return <rect key={i}
                    x={qx-qSz/2+mx*cell+1} y={qy-qSz/2+my*cell+1}
                    width={cell-1} height={cell-1} fill="#111" rx="0.3"/>;
                })}
                {/* Detection box overlay */}
                <rect x={qx-qSz/2-3} y={qy-qSz/2-3} width={qSz+6} height={qSz+6}
                  fill="none" rx="2"
                  stroke={aligned ? "#00ff78" : aligning ? "#ffa726" : "#ffd740"}
                  strokeWidth="2.5"
                  filter={aligned ? "drop-shadow(0 0 6px #00ff78)" : undefined}/>
                <circle cx={qx} cy={qy} r="2.5"
                  fill={aligned?"#00ff78":aligning?"#ffa726":"#ffd740"}/>
                {/* Line from center to QR */}
                <line x1={CX} y1={CY} x2={qx} y2={qy}
                  stroke={aligned?"#00ff7860":"#ffd74040"}
                  strokeWidth="1" strokeDasharray="3 3"/>
              </g>
            )}

            {/* Aligned flash ring */}
            {aligned && (
              <circle cx={CX} cy={CY} r={pulseR}
                fill="none" stroke="#00ff78" strokeWidth="1.5"
                opacity={0.25+0.2*Math.sin(t*7)}/>
            )}

            {/* Vignette */}
            <rect width={VB} height={VB} fill="url(#vig)" pointerEvents="none"/>

            {/* Vignette on top of everything */}
            <rect width={VB} height={VB} fill="url(#vig)" pointerEvents="none"/>

            {/* Corner HUD marks — visible on bright bg */}
            {[[-1,-1],[1,-1],[-1,1],[1,1]].map(([dx,dy],i)=>(
              <g key={i} stroke="rgba(0,0,0,0.45)" strokeWidth="2">
                <line x1={CX+dx*(VB/2-5)} y1={CY+dy*(VB/2-5)}
                      x2={CX+dx*(VB/2-14)} y2={CY+dy*(VB/2-5)}/>
                <line x1={CX+dx*(VB/2-5)} y1={CY+dy*(VB/2-5)}
                      x2={CX+dx*(VB/2-5)} y2={CY+dy*(VB/2-14)}/>
              </g>
            ))}
          </svg>

          {/* FPS badge */}
          <div style={{
            position:"absolute", top:8, left:8,
            fontSize:10, letterSpacing:1, fontFamily:"'Share Tech Mono',monospace",
            background:"rgba(0,0,0,0.55)", padding:"2px 7px", borderRadius:3,
            color: fps>=24?"#00ff78":fps>=14?"#ffa726":"#ef5350",
          }}>{fps} FPS</div>

          {/* Conf badge */}
          {decoded && (
            <div style={{
              position:"absolute", top:8, right:8,
              fontSize:10, fontFamily:"'Share Tech Mono',monospace",
              background:"rgba(0,0,0,0.55)", padding:"2px 7px", borderRadius:3,
              color:"#ffd740", letterSpacing:1,
            }}>CONF 0.92</div>
          )}
        </div>

        {/* ── Right panel ────────────────────────────────── */}
        <div style={{ flex:1, maxWidth:290, display:"flex",
                      flexDirection:"column", gap:12 }}>

          {/* Status */}
          <div style={{
            background:"#04080b", border:"1px solid #0d1e28",
            borderRadius:4, padding:"13px 15px",
          }}>
            <div style={{ fontSize:9, color:"#37474f", letterSpacing:3,
                          marginBottom:12 }}>SYSTEM STATE</div>
            <StageDot label="S1  PRESENCE" active={isVisible}     color="#64b5f6" desc="Finder patterns detected"/>
            <StageDot label="S2  DECODED"  active={decoded}        color="#ffd740" desc="QR data read"/>
            <StageDot label="S3  ALIGNED"  active={aligned}        color="#00ff78" desc="Center lock confirmed"/>
          </div>

          {/* Offset */}
          <div style={{
            background:"#04080b", border:"1px solid #0d1e28",
            borderRadius:4, padding:"13px 15px",
          }}>
            <div style={{ fontSize:9, color:"#37474f", letterSpacing:3,
                          marginBottom:12 }}>OFFSET VECTOR</div>
            <OffsetMeter label="X" value={decoded?ox:0} active={decoded}/>
            <OffsetMeter label="Y" value={decoded?oy:0} active={decoded}/>
            <div style={{ fontSize:9, color:"#37474f", letterSpacing:2,
                          marginTop:8, marginBottom:4 }}>MAGNITUDE</div>
            <div style={{
              fontFamily:"'Orbitron',monospace", fontWeight:700,
              fontSize:22,
              color: aligned?"#00ff78":decoded?"#ffa726":"#1e2a30",
              textShadow: aligned?"0 0 16px #00ff78":"none",
              transition:"all 0.3s",
            }}>
              {decoded
                ? dist2(ox,oy).toFixed(4)
                : "0.0000"}
            </div>
          </div>

          {/* QR data */}
          <div style={{
            background:"#04080b", border:"1px solid #0d1e28",
            borderRadius:4, padding:"13px 15px", minHeight:72,
          }}>
            <div style={{ fontSize:9, color:"#37474f", letterSpacing:3,
                          marginBottom:8 }}>DECODED DATA</div>
            {decoded ? (
              <div style={{
                fontSize:11, color:"#ffd740", wordBreak:"break-all",
                lineHeight:1.7, animation:"fadeIn 0.3s ease",
              }}>
                {qr.text}
              </div>
            ) : (
              <div style={{ fontSize:10, color:"#1a2530" }}>— NO DATA —</div>
            )}
          </div>

          {/* Alert log */}
          <div style={{
            background:"#04080b", border:"1px solid #0d1e28",
            borderRadius:4, padding:"13px 15px", minHeight:80,
          }}>
            <div style={{
              fontSize:9, color:"#37474f", letterSpacing:3, marginBottom:10,
              display:"flex", justifyContent:"space-between",
            }}>
              <span>ALERT LOG</span>
              <span style={{ color: alertLog.length?"#00ff78":"#263238" }}>
                {alertLog.length} events
              </span>
            </div>
            {alertLog.length===0 ? (
              <div style={{ fontSize:10, color:"#1a2530" }}>— NO ALERTS YET —</div>
            ) : alertLog.map((e,i) => (
              <div key={e.id} style={{
                borderLeft:`2px solid ${i===0?"#00ff78":"#1e3040"}`,
                paddingLeft:8, marginBottom:9,
                animation: i===0?"slideIn 0.35s ease":"none",
              }}>
                <div style={{ fontSize:9, letterSpacing:1,
                              color:i===0?"#00ff78":"#2e4a38" }}>
                  #{e.id} · {e.time}
                </div>
                <div style={{ fontSize:10, marginTop:2, wordBreak:"break-all",
                              color:i===0?"#a5d6a7":"#2e4a38" }}>
                  {e.data.length>26 ? e.data.slice(0,26)+"…" : e.data}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Status banner ──────────────────────────────────── */}
      <div style={{
        marginTop:20, zIndex:1,
        padding:"9px 22px",
        background:"#04080b",
        border:`1px solid ${bannerClr}44`,
        borderRadius:4,
        fontSize:12, letterSpacing:2, color:bannerClr,
        boxShadow: aligned ? `0 0 30px ${bannerClr}22` : "none",
        transition:"all 0.35s",
        display:"flex", alignItems:"center", gap:10,
      }}>
        <div style={{
          width:7, height:7, borderRadius:"50%",
          background:bannerClr,
          boxShadow: isVisible ? `0 0 8px ${bannerClr}` : "none",
          animation: isVisible ? "pulse 1s infinite" : "none",
          transition:"all 0.3s",
        }}/>
        {bannerTxt}
      </div>

      {/* ── How to run ─────────────────────────────────────── */}
      <div style={{
        marginTop:16, zIndex:1, width:"100%", maxWidth:618,
        background:"#04080b", border:"1px solid #0d1e28",
        borderRadius:4, padding:"12px 16px",
      }}>
        <div style={{ fontSize:9, color:"#37474f", letterSpacing:3,
                      marginBottom:8 }}>HOW TO RUN ON YOUR LAPTOP</div>
        <div style={{ fontSize:10, color:"#546e7a", lineHeight:1.9 }}>
          <span style={{ color:"#263238" }}>1.</span>{" "}
          <code style={{ color:"#64b5f6" }}>pip install opencv-python numpy ultralytics torch</code>
          <br/>
          <span style={{ color:"#263238" }}>2.</span>{" "}
          <code style={{ color:"#64b5f6" }}>python qr_detection_system.py</code>
          <span style={{ color:"#263238" }}>{" "}  — runs immediately, no weights needed</span>
          <br/>
          <span style={{ color:"#263238" }}>3.</span>{" "}
          Train in Colab → download{" "}
          <code style={{ color:"#ffd740" }}>qr_best.pt</code> →
          <code style={{ color:"#64b5f6" }}> python qr_detection_system.py --weights qr_best.pt</code>
        </div>
      </div>

      <div style={{ marginTop:10, fontSize:9, color:"#1a2530",
                    letterSpacing:2, zIndex:1 }}>
        LIVE SIMULATION  ·  REAL SYSTEM RUNS LOCALLY WITH LAPTOP CAMERA
      </div>
    </div>
  );
}
