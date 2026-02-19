import { useState, useRef, useEffect, useCallback } from "react";
import { supabase } from "./supabaseClient";

/* ─── Constants ─────────────────────────────────────────────── */
const CATS = {
  work:         { label:"Work",         color:"#3B82F6", bg:"#0a1929" },
  gym:          { label:"Gym",          color:"#10B981", bg:"#022c1e" },
  study:        { label:"Study",        color:"#F59E0B", bg:"#271a00" },
  relationship: { label:"Relationship", color:"#F472B6", bg:"#2d0a1a" },
  hustle:       { label:"Side Hustle",  color:"#A78BFA", bg:"#160b33" },
  personal:     { label:"Personal",     color:"#94A3B8", bg:"#111827" },
};
const DAYS    = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const HOURS   = Array.from({ length:18 }, (_,i) => i + 6);
const PX_HR   = 64;
const TIME_W  = 52;
const MIN_DUR = 0.25;

const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v,lo,hi) => Math.max(lo, Math.min(hi, v));
const toY   = h => (h - 6) * PX_HR;
const snapH = y => Math.round(((y / PX_HR) + 6) * 4) / 4;

function fmt(h) {
  const hr  = Math.floor(h);
  const min = Math.round((h - hr) * 60);
  const ap  = hr >= 12 ? "pm" : "am";
  const d   = hr > 12 ? hr - 12 : hr === 0 ? 12 : hr;
  return `${d}${min ? `:${String(min).padStart(2,"0")}` : ""}${ap}`;
}

/* ─── Date helpers ──────────────────────────────────────────── */
function localKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getWeekMonday(offset = 0) {
  const now = new Date();
  const dow = now.getDay();
  const toMon = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(now);
  mon.setDate(now.getDate() + toMon + offset * 7);
  mon.setHours(0, 0, 0, 0);
  return mon;
}

function getWeekDates(offset = 0) {
  const mon = getWeekMonday(offset);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    return d;
  });
}

function fmtRange(dates) {
  const o1 = { month:"short", day:"numeric" };
  const o2 = { month:"short", day:"numeric", year:"numeric" };
  return `${dates[0].toLocaleDateString("en-GB", o1)} – ${dates[6].toLocaleDateString("en-GB", o2)}`;
}

const TODAY = localKey(new Date());

/* ─── Overlap layout ────────────────────────────────────────── */
function computeLayout(evs) {
  const sorted = [...evs].sort((a,b) => a.start - b.start);
  const cols = [], res = {};
  sorted.forEach(ev => {
    const end = ev.start + ev.dur;
    let placed = false;
    for (let c = 0; c < cols.length; c++) {
      if (cols[c].every(o => end <= o.start || ev.start >= o.start + o.dur)) {
        cols[c].push(ev); res[ev.id] = c; placed = true; break;
      }
    }
    if (!placed) { cols.push([ev]); res[ev.id] = cols.length - 1; }
  });
  const total = cols.length;
  Object.keys(res).forEach(id => { res[id] = { col: res[id], total }; });
  return res;
}

/* ─── DB helpers: convert between app shape and DB shape ─────── */
// DB columns use snake_case; app uses camelCase/short names
function evFromDB(row) {
  return {
    id:    row.id,
    dk:    row.dk,
    start: row.start_time,
    dur:   row.dur,
    title: row.title,
    cat:   row.cat,
    gid:   row.gid || null,
    notes: row.notes || "",
  };
}
function evToDB(ev) {
  return {
    id:         ev.id,
    dk:         ev.dk,
    start_time: ev.start,
    dur:        ev.dur,
    title:      ev.title,
    cat:        ev.cat,
    gid:        ev.gid || null,
    notes:      ev.notes || "",
  };
}

/* ══════════════════════════════════════════════════════════════
   App
══════════════════════════════════════════════════════════════ */
export default function App() {
  const [events,      setEvents]      = useState([]);
  const [groups,      setGroups]      = useState({});
  const [presetList,  setPresetList]  = useState([]);
  const [loading,     setLoading]     = useState(true);
  const [weekOffset,  setWeekOffset]  = useState(0);
  const [modal,       setModal]       = useState(null);
  const [nameModal,   setNameModal]   = useState(null);
  const [groupMenu,   setGroupMenu]   = useState(null);
  const [showPresets, setShowPresets] = useState(false);
  const [buildPreset, setBuildPreset] = useState(false);
  const [groupMode,   setGroupMode]   = useState(false);
  const [selecting,   setSelecting]   = useState([]);
  const [active,      setActive]      = useState(false);

  const gridEl  = useRef(null);
  const dragRef = useRef(null);
  const wkRef   = useRef([]);

  const weekDates = getWeekDates(weekOffset);
  const weekKeys  = weekDates.map(localKey);
  wkRef.current   = weekKeys;

  /* ── Load everything from Supabase on mount ─────────────────── */
  useEffect(() => {
    async function loadAll() {
      setLoading(true);
      const [evRes, grpRes, preRes] = await Promise.all([
        supabase.from("events").select("*"),
        supabase.from("groups").select("*"),
        supabase.from("presets").select("*"),
      ]);
      if (evRes.data)  setEvents(evRes.data.map(evFromDB));
      if (grpRes.data) {
        const grpMap = {};
        grpRes.data.forEach(g => { grpMap[g.id] = { name: g.name }; });
        setGroups(grpMap);
      }
      if (preRes.data) setPresetList(preRes.data.map(p => ({ id:p.id, name:p.name, items:p.items })));
      setLoading(false);
    }
    loadAll();
  }, []);

  /* ── Real-time subscriptions — changes on one device appear on the other ── */
  useEffect(() => {
    const evSub = supabase
      .channel("events-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "events" }, payload => {
        if (payload.eventType === "INSERT") {
          setEvents(prev => {
            if (prev.find(e => e.id === payload.new.id)) return prev;
            return [...prev, evFromDB(payload.new)];
          });
        }
        if (payload.eventType === "UPDATE") {
          setEvents(prev => prev.map(e => e.id === payload.new.id ? evFromDB(payload.new) : e));
        }
        if (payload.eventType === "DELETE") {
          setEvents(prev => prev.filter(e => e.id !== payload.old.id));
        }
      })
      .subscribe();

    const grpSub = supabase
      .channel("groups-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "groups" }, payload => {
        if (payload.eventType === "INSERT" || payload.eventType === "UPDATE") {
          setGroups(prev => ({ ...prev, [payload.new.id]: { name: payload.new.name } }));
        }
        if (payload.eventType === "DELETE") {
          setGroups(prev => { const n = {...prev}; delete n[payload.old.id]; return n; });
        }
      })
      .subscribe();

    const preSub = supabase
      .channel("presets-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "presets" }, payload => {
        if (payload.eventType === "INSERT") {
          setPresetList(prev => {
            if (prev.find(p => p.id === payload.new.id)) return prev;
            return [...prev, { id:payload.new.id, name:payload.new.name, items:payload.new.items }];
          });
        }
        if (payload.eventType === "DELETE") {
          setPresetList(prev => prev.filter(p => p.id !== payload.old.id));
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(evSub);
      supabase.removeChannel(grpSub);
      supabase.removeChannel(preSub);
    };
  }, []);

  /* ── Window pointer listeners ───────────────────────────────── */
  useEffect(() => {
    function onMove(e) {
      const d = dragRef.current;
      if (!d || !gridEl.current) return;
      const rect = gridEl.current.getBoundingClientRect();
      if (d.type === "resize") {
        const rawDur = d.snapDur + (e.clientY - d.startY) / PX_HR;
        const newDur = clamp(Math.round(rawDur * 4) / 4, MIN_DUR, 23 - d.snapStart);
        setEvents(prev => prev.map(ev => ev.id === d.evId ? { ...ev, dur: newDur } : ev));
        return;
      }
      if (d.type === "move") {
        const keys    = wkRef.current;
        const colW    = (rect.width - TIME_W) / 7;
        const colIdx  = clamp(Math.floor((e.clientX - rect.left - TIME_W) / colW), 0, 6);
        const newStart = clamp(snapH(e.clientY - rect.top - d.grabOffY), 6, 22.75);
        const anchor   = keys.indexOf(d.anchorDk);
        const dCol     = colIdx - (anchor >= 0 ? anchor : 0);
        const dStart   = newStart - d.anchorStart;
        setEvents(prev => prev.map(ev => {
          if (!d.ids.includes(ev.id)) return ev;
          const s    = d.snap.find(x => x.id === ev.id);
          const eCol = keys.indexOf(s.dk);
          const nCol = clamp((eCol >= 0 ? eCol : 0) + dCol, 0, 6);
          return { ...ev, dk: keys[nCol], start: clamp(s.start + dStart, 6, 22.75) };
        }));
      }
    }
    async function onUp() {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      setActive(false);
      // Save final positions to DB — works for both mouse and touch
      setEvents(prev => {
        let changed;
        if (d.type === "move")   changed = prev.filter(ev => d.ids && d.ids.includes(ev.id));
        if (d.type === "resize") changed = prev.filter(ev => ev.id === d.evId);
        if (changed && changed.length > 0) {
          changed.forEach(ev => supabase.from("events").update(evToDB(ev)).eq("id", ev.id));
        }
        return prev;
      });
    }
    // Touch support — extract coords from first touch point, reuse same move/up logic
    function onTouchMove(e) {
      if (dragRef.current) e.preventDefault(); // freeze page scroll while dragging
      const t = e.touches[0]; if (t) onMove({ clientX:t.clientX, clientY:t.clientY });
    }
    function onTouchEnd()   { onUp(); }

    window.addEventListener("mousemove",   onMove);
    window.addEventListener("mouseup",     onUp);
    window.addEventListener("touchmove",   onTouchMove, { passive:false }); // passive:false needed for preventDefault
    window.addEventListener("touchend",    onTouchEnd);
    window.addEventListener("touchcancel", onTouchEnd);
    return () => {
      window.removeEventListener("mousemove",   onMove);
      window.removeEventListener("mouseup",     onUp);
      window.removeEventListener("touchmove",   onTouchMove);
      window.removeEventListener("touchend",    onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
    };
  }, []);

  /* ── Drag / resize ──────────────────────────────────────────── */
  function beginMove(e, evId) {
    e.preventDefault(); e.stopPropagation();
    const ev = events.find(x => x.id === evId);
    if (!ev) return;
    const ids    = ev.gid ? events.filter(x => x.gid === ev.gid).map(x => x.id) : [evId];
    const rect   = gridEl.current.getBoundingClientRect();
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    dragRef.current = {
      type:"move", ids,
      anchorDk: ev.dk, anchorStart: ev.start,
      grabOffY: clientY - rect.top - toY(ev.start),
      snap: events.map(x => ({ id:x.id, dk:x.dk, start:x.start })),
    };
    setActive(true);
  }

  function beginResize(e, evId) {
    e.preventDefault(); e.stopPropagation();
    const ev = events.find(x => x.id === evId);
    if (!ev) return;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    dragRef.current = { type:"resize", evId, ids:[evId], snapDur:ev.dur, snapStart:ev.start, startY:clientY };
    setActive(true);
  }

  /* ── Column click → add ─────────────────────────────────────── */
  function colClick(e, dk) {
    if (dragRef.current || groupMode) return;
    if (e.target !== e.currentTarget) return;
    const rect  = e.currentTarget.getBoundingClientRect();
    const start = clamp(snapH(e.clientY - rect.top), 6, 22.75);
    setModal({ type:"add", dk, start });
  }

  /* ── Group operations ───────────────────────────────────────── */
  function toggleSelect(evId) {
    const ev = events.find(x => x.id === evId);
    if (!ev) return;
    if (ev.gid) { alert(`"${ev.title}" is already in a group.\nDouble-click → ⊟ Ungroup to remove it first.`); return; }
    setSelecting(prev => prev.includes(evId) ? prev.filter(x => x !== evId) : [...prev, evId]);
  }
  function confirmGroup() { if (selecting.length >= 2) setNameModal({ ids:[...selecting] }); }

  async function saveGroup(name, ids) {
    const gid = `g${uid()}`;
    const grpName = name.trim() || "My Block";
    await supabase.from("groups").insert({ id: gid, name: grpName });
    setGroups(prev => ({ ...prev, [gid]:{ name: grpName } }));
    const updated = events.map(ev => ids.includes(ev.id) ? { ...ev, gid } : ev);
    setEvents(updated);
    await Promise.all(ids.map(id => {
      const ev = updated.find(e => e.id === id);
      return supabase.from("events").update({ gid }).eq("id", id);
    }));
    setSelecting([]); setGroupMode(false); setNameModal(null);
  }

  async function ungroupOne(evId) {
    setEvents(prev => prev.map(ev => ev.id === evId ? { ...ev, gid:null } : ev));
    await supabase.from("events").update({ gid: null }).eq("id", evId);
  }

  async function dissolveGroup(gid) {
    setEvents(prev => prev.map(ev => ev.gid === gid ? { ...ev, gid:null } : ev));
    setGroups(prev => { const n = {...prev}; delete n[gid]; return n; });
    setGroupMenu(null);
    await supabase.from("events").update({ gid: null }).eq("gid", gid);
    await supabase.from("groups").delete().eq("id", gid);
  }

  async function renameGroup(gid, name) {
    if (!name.trim()) return;
    setGroups(prev => ({ ...prev, [gid]:{ ...prev[gid], name:name.trim() } }));
    setGroupMenu(null);
    await supabase.from("groups").update({ name: name.trim() }).eq("id", gid);
  }

  /* ── Presets ─────────────────────────────────────────────────── */
  async function dropPreset(p, dk) {
    const gid = `g${uid()}`; let offset = 0;
    const newEvs = p.items.map(item => {
      const ev = { id:uid(), dk, start:9+offset, dur:item.dur, title:item.title, cat:item.cat, gid, notes:"" };
      offset += item.dur; return ev;
    });
    setGroups(prev => ({ ...prev, [gid]:{ name:p.name } }));
    setEvents(prev => [...prev, ...newEvs]);
    setShowPresets(false);
    await supabase.from("groups").insert({ id: gid, name: p.name });
    await supabase.from("events").insert(newEvs.map(evToDB));
  }

  async function saveCustomPreset(name, items) {
    const id = `cp${uid()}`;
    const preset = { id, name, items };
    setPresetList(prev => [...prev, preset]);
    setBuildPreset(false);
    await supabase.from("presets").insert({ id, name, items });
  }

  async function deletePreset(id) {
    setPresetList(prev => prev.filter(p => p.id !== id));
    await supabase.from("presets").delete().eq("id", id);
  }

  /* ── Event save/delete ───────────────────────────────────────── */
  async function handleSaveEvent(ev) {
    if (modal.type === "add") {
      const newEv = { ...ev, id: uid(), gid: null };
      setEvents(prev => [...prev, newEv]);
      await supabase.from("events").insert(evToDB(newEv));
    } else {
      setEvents(prev => prev.map(x => x.id === ev.id ? ev : x));
      await supabase.from("events").update(evToDB(ev)).eq("id", ev.id);
    }
    setModal(null);
  }

  async function handleDeleteEvent(id) {
    setEvents(prev => prev.filter(x => x.id !== id));
    setModal(null);
    await supabase.from("events").delete().eq("id", id);
  }

  /* ── Bracket geometry ───────────────────────────────────────── */
  const brackets = [];
  Object.keys(groups).forEach(gid => {
    weekKeys.forEach((wk, dayIdx) => {
      const evs = events.filter(ev => ev.gid === gid && ev.dk === wk);
      if (evs.length < 2) return;
      const sorted = [...evs].sort((a,b) => a.start - b.start);
      brackets.push({ gid, dayIdx,
        top:    toY(sorted[0].start),
        bottom: toY(sorted[sorted.length-1].start + sorted[sorted.length-1].dur),
      });
    });
  });

  /* ════════════════════════════════════════════════════════════
     Render
  ════════════════════════════════════════════════════════════ */
  if (loading) return (
    <div style={{ fontFamily:"'DM Mono',monospace", background:"#07070f", minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center", color:"#33334d", fontSize:"13px" }}>
      Loading your calendar…
    </div>
  );

  return (
    <div style={{ fontFamily:"'DM Mono','Fira Mono',monospace", background:"#07070f", minHeight:"100vh", color:"#e2e8f0", userSelect:"none" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@300;400;500&family=Syne:wght@700;800&display=swap');
        *, *::before, *::after { box-sizing:border-box; margin:0; padding:0; }
        ::-webkit-scrollbar{width:4px} ::-webkit-scrollbar-track{background:#07070f} ::-webkit-scrollbar-thumb{background:#1c1c30;border-radius:2px}
        .evb:hover { filter:brightness(1.28) }
        .hbtn { cursor:pointer; border:none; outline:none } .hbtn:hover { opacity:.75 }
        input, select, textarea { font-family:inherit; color:#e2e8f0; outline:none }
        .pcrd:hover { background:#0f0f22 !important }
        .rz { opacity:0; transition:opacity .15s }
        .evb:hover .rz { opacity:1 }
      `}</style>

      {/* ── Header ── */}
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", padding:"10px 18px", borderBottom:"1px solid #12122a", background:"#09091a", flexWrap:"wrap", gap:8 }}>
        <div style={{ display:"flex", alignItems:"center", gap:14 }}>
          <span style={{ fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:"17px", letterSpacing:"-0.5px" }}>WEEKBLOCK</span>
          <div style={{ display:"flex", alignItems:"center", gap:5 }}>
            <button className="hbtn" onClick={() => setWeekOffset(w => w-1)}
              style={{ background:"#12122a", border:"1px solid #1f1f3a", color:"#bbb", borderRadius:5, width:26, height:26, display:"flex", alignItems:"center", justifyContent:"center", fontSize:"15px", lineHeight:1 }}>‹</button>
            <span style={{ fontSize:"11px", color:"#55557a", width:152, textAlign:"center", whiteSpace:"nowrap" }}>{fmtRange(weekDates)}</span>
            <button className="hbtn" onClick={() => setWeekOffset(w => w+1)}
              style={{ background:"#12122a", border:"1px solid #1f1f3a", color:"#bbb", borderRadius:5, width:26, height:26, display:"flex", alignItems:"center", justifyContent:"center", fontSize:"15px", lineHeight:1 }}>›</button>
            {weekOffset !== 0 && (
              <button className="hbtn" onClick={() => setWeekOffset(0)}
                style={{ background:"#1a1a30", border:"1px solid #2a2a48", color:"#8888bb", borderRadius:5, padding:"3px 10px", fontSize:"10px", fontFamily:"inherit" }}>Today</button>
            )}
          </div>
        </div>
        <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
          {Object.entries(CATS).map(([k,v]) => (
            <div key={k} style={{ display:"flex", alignItems:"center", gap:4 }}>
              <div style={{ width:6, height:6, borderRadius:2, background:v.color }}/>
              <span style={{ fontSize:"9px", color:"#33334d" }}>{v.label}</span>
            </div>
          ))}
        </div>
        <div style={{ display:"flex", gap:6, alignItems:"center" }}>
          {groupMode ? (
            <>
              <div style={{ background:"#1a1200", border:"1px solid #f59e0b33", borderRadius:6, padding:"5px 11px", fontSize:"11px", color:"#f59e0b" }}>
                {selecting.length} selected
              </div>
              <button className="hbtn" disabled={selecting.length < 2} onClick={confirmGroup}
                style={{ background:selecting.length>=2?"#f59e0b":"#2a2000", color:selecting.length>=2?"#000":"#665500", padding:"5px 12px", borderRadius:6, fontSize:"11px", fontFamily:"inherit", cursor:selecting.length>=2?"pointer":"not-allowed" }}>
                ⊞ Link
              </button>
              <button className="hbtn" onClick={() => { setGroupMode(false); setSelecting([]); }}
                style={{ background:"#12122a", color:"#666", padding:"5px 10px", borderRadius:6, fontSize:"11px", fontFamily:"inherit", border:"1px solid #1f1f3a" }}>Cancel</button>
            </>
          ) : (
            <>
              <button className="hbtn" onClick={() => setGroupMode(true)}
                style={{ background:"#12122a", color:"#e2e8f0", padding:"5px 12px", borderRadius:6, fontSize:"11px", fontFamily:"inherit", border:"1px solid #1f1f3a" }}>⊞ Groups</button>
              <button className="hbtn" onClick={() => setShowPresets(true)}
                style={{ background:"#4c1d95", color:"#fff", padding:"5px 12px", borderRadius:6, fontSize:"11px", fontFamily:"inherit" }}>⚡ Presets</button>
            </>
          )}
        </div>
      </div>

      {/* ── Day headers ── */}
      <div style={{ display:"grid", gridTemplateColumns:`${TIME_W}px repeat(7,1fr)`, borderBottom:"1px solid #12122a", background:"#09091a" }}>
        <div/>
        {weekDates.map((date, i) => {
          const wk = weekKeys[i], isToday = wk === TODAY;
          return (
            <div key={wk} style={{ padding:"7px 0 8px", textAlign:"center", borderLeft:"1px solid #12122a" }}>
              <div style={{ fontSize:"10px", fontFamily:"'Syne',sans-serif", fontWeight:700, letterSpacing:"0.5px", color:isToday?"#3B82F6":"#33334d" }}>{DAYS[i]}</div>
              <div style={{ display:"inline-flex", alignItems:"center", justifyContent:"center", width:28, height:28, borderRadius:"50%", marginTop:2, background:isToday?"#3B82F6":"transparent" }}>
                <span style={{ fontSize:"13px", fontWeight:isToday?700:400, color:isToday?"#fff":"#5a5a7a" }}>{date.getDate()}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Grid ── */}
      <div ref={gridEl} style={{ display:"grid", gridTemplateColumns:`${TIME_W}px repeat(7,1fr)`, overflowY:"auto", maxHeight:"calc(100vh - 116px)", cursor:active?"grabbing":"default" }}>
        <div style={{ background:"#07070f" }}>
          {HOURS.map(h => (
            <div key={h} style={{ height:PX_HR, borderBottom:"1px solid #0d0d1f", display:"flex", alignItems:"flex-start", justifyContent:"flex-end", paddingRight:7, paddingTop:4 }}>
              <span style={{ fontSize:"9px", color:"#3a3a5a", whiteSpace:"nowrap" }}>{fmt(h)}</span>
            </div>
          ))}
        </div>

        {weekKeys.map((wk, dayIdx) => {
          const isToday = wk === TODAY;
          const dayEvs  = events.filter(ev => ev.dk === wk);
          const layout  = computeLayout(dayEvs);
          return (
            <div key={wk} onClick={e => colClick(e, wk)}
              style={{ position:"relative", borderLeft:"1px solid #0d0d1f", background:isToday?"rgba(59,130,246,0.025)":"transparent", cursor:active?"grabbing":groupMode?"default":"crosshair" }}>
              {HOURS.map(h => <div key={h} style={{ height:PX_HR, borderBottom:"1px solid #0d0d1f", pointerEvents:"none" }}/>)}

              {brackets.filter(b => b.dayIdx === dayIdx).map(b => (
                <div key={b.gid}
                  title={`${groups[b.gid]?.name} — click to manage`}
                  onClick={e => { e.stopPropagation(); setGroupMenu({ gid:b.gid, x:e.clientX, y:e.clientY }); }}
                  onMouseDown={e => e.stopPropagation()}
                  onMouseEnter={e => e.currentTarget.style.background="#f59e0b"}
                  onMouseLeave={e => e.currentTarget.style.background="#f59e0b66"}
                  style={{ position:"absolute", left:1, top:b.top, height:b.bottom-b.top, width:6, background:"#f59e0b66", borderRadius:3, zIndex:6, cursor:"pointer", transition:"background .15s" }}
                />
              ))}

              {dayEvs.map(ev => {
                const c      = CATS[ev.cat] || CATS.personal;
                const px_h   = Math.max(ev.dur * PX_HR - 2, 18);
                const inGrp  = !!ev.gid;
                const isSel  = groupMode && selecting.includes(ev.id);
                const dimmed = groupMode && inGrp;
                const { col, total } = layout[ev.id] || { col:0, total:1 };
                const lOff = inGrp ? 10 : 6;
                const pct  = (1 / total) * 100;
                return (
                  <div key={ev.id} className="evb"
                    onMouseDown={e => { if (groupMode) { e.stopPropagation(); toggleSelect(ev.id); return; } beginMove(e, ev.id); }}
                    onTouchStart={e => { if (!groupMode) beginMove(e, ev.id); }}
                    onDoubleClick={e => { e.stopPropagation(); if (!groupMode) setModal({ type:"edit", event:ev }); }}
                    style={{
                      position:"absolute", top:toY(ev.start), height:px_h,
                      left:`calc(${lOff}px + ${col * pct}%)`, width:`calc(${pct}% - ${lOff + 4}px)`,
                      background:isSel?"#2a1a00":c.bg,
                      border:`1px solid ${isSel?"#f59e0b":c.color+"44"}`,
                      borderLeft:`3px solid ${isSel?"#f59e0b":c.color}`,
                      borderRadius:5, overflow:"hidden",
                      cursor:groupMode?(dimmed?"not-allowed":"pointer"):active?"grabbing":"grab",
                      zIndex:10+col, opacity:dimmed?0.45:1, outline:isSel?"2px solid #f59e0b":"none",
                    }}>
                    <div style={{ padding:"3px 5px 12px 5px", pointerEvents:"none" }}>
                      <div style={{ fontSize:"10px", fontWeight:500, color:isSel?"#f59e0b":c.color, lineHeight:1.3, whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{ev.title}</div>
                      {px_h > 28 && (
                        <div style={{ fontSize:"9px", color:"#3a3a5a", marginTop:1, whiteSpace:"nowrap" }}>
                          {fmt(ev.start)}–{fmt(ev.start + ev.dur)}
                          {inGrp && <span style={{ marginLeft:4, color:"#f59e0b55", fontSize:"8px" }}>⊞</span>}
                          {ev.notes && <span style={{ marginLeft:5, color:"#3a3a5a", fontSize:"9px" }} title={ev.notes}>≡</span>}
                        </div>
                      )}
                    </div>
                    {!groupMode && (
                      <div className="rz" onMouseDown={e => { e.stopPropagation(); beginResize(e, ev.id); }} onTouchStart={e => { e.stopPropagation(); beginResize(e, ev.id); }}
                        style={{ position:"absolute", bottom:0, left:0, right:0, height:10, cursor:"ns-resize", display:"flex", alignItems:"center", justifyContent:"center", background:"linear-gradient(transparent,rgba(255,255,255,0.06))", borderRadius:"0 0 4px 4px" }}>
                        <div style={{ width:18, height:2, borderRadius:1, background:"rgba(255,255,255,0.2)" }}/>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* ── Modals ── */}
      {nameModal && <NameGroupModal count={nameModal.ids.length} onSave={name => saveGroup(name, nameModal.ids)} onCancel={() => { setNameModal(null); setSelecting([]); setGroupMode(false); }} />}

      {groupMenu && groups[groupMenu.gid] && (
        <GroupMenu name={groups[groupMenu.gid].name} x={groupMenu.x} y={groupMenu.y}
          onClose={() => setGroupMenu(null)}
          onDissolve={() => dissolveGroup(groupMenu.gid)}
          onRename={n => renameGroup(groupMenu.gid, n)} />
      )}

      {showPresets && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.85)", zIndex:200, display:"flex", alignItems:"center", justifyContent:"center" }} onClick={() => setShowPresets(false)}>
          <div style={{ background:"#09091a", border:"1px solid #1f1f3a", borderRadius:12, padding:24, width:520, maxWidth:"94vw", maxHeight:"85vh", display:"flex", flexDirection:"column" }} onClick={e=>e.stopPropagation()}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:14 }}>
              <span style={{ fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:"15px" }}>⚡ Presets</span>
              <button className="hbtn" onClick={() => { setShowPresets(false); setBuildPreset(true); }}
                style={{ background:"#4c1d95", color:"#fff", padding:"6px 13px", borderRadius:6, fontSize:"11px", fontFamily:"inherit" }}>+ New Preset</button>
            </div>
            <p style={{ fontSize:"10px", color:"#33334d", marginBottom:14, lineHeight:1.7, flexShrink:0 }}>Drop onto a day — lands at 9am as a linked group.</p>
            <div style={{ overflowY:"auto", flex:1 }}>
              {presetList.length === 0 && <div style={{ textAlign:"center", color:"#33334d", fontSize:"11px", padding:"28px 0" }}>No presets. Click "+ New Preset".</div>}
              {presetList.map(p => (
                <div key={p.id} className="pcrd" style={{ background:"#0c0c1e", border:"1px solid #1f1f3a", borderRadius:8, padding:"12px 14px", marginBottom:8 }}>
                  <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:7 }}>
                    <span style={{ fontWeight:500, fontSize:"12px" }}>{p.name}</span>
                    <button className="hbtn" onClick={() => deletePreset(p.id)} style={{ background:"none", border:"none", color:"#f87171", fontSize:"14px" }}>✕</button>
                  </div>
                  <div style={{ display:"flex", gap:5, flexWrap:"wrap", marginBottom:10 }}>
                    {p.items.map((it,i) => { const cc=CATS[it.cat]; return <span key={i} style={{ background:cc.bg, border:`1px solid ${cc.color}44`, color:cc.color, fontSize:"9px", padding:"2px 7px", borderRadius:4 }}>{it.title} · {it.dur<1?`${it.dur*60}min`:`${it.dur}h`}</span>; })}
                  </div>
                  <div style={{ display:"flex", gap:4 }}>
                    {weekDates.map((date, i) => (
                      <button key={i} className="hbtn" onClick={() => dropPreset(p, weekKeys[i])}
                        style={{ flex:1, background:"#12122a", color:weekKeys[i]===TODAY?"#3B82F6":"#555", padding:"4px 0", borderRadius:4, fontSize:"8px", fontFamily:"inherit", border:`1px solid ${weekKeys[i]===TODAY?"#3B82F640":"#1f1f3a"}`, lineHeight:1.5, textAlign:"center" }}>
                        <div>{DAYS[i]}</div>
                        <div style={{ fontSize:"9px", fontWeight:500 }}>{date.getDate()}</div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {buildPreset && <PresetBuilder onSave={saveCustomPreset} onCancel={() => setBuildPreset(false)} />}

      {modal && (
        <EventModal modal={modal} weekDates={weekDates} weekKeys={weekKeys}
          onClose={() => setModal(null)}
          onSave={handleSaveEvent}
          onDelete={handleDeleteEvent}
          onUngroup={id => { ungroupOne(id); setModal(null); }} />
      )}

      <div style={{ position:"fixed", bottom:14, right:14, fontSize:"9px", color:"#17172e", lineHeight:2, textAlign:"right", pointerEvents:"none" }}>
        <div>Click empty slot → add event</div>
        <div>Drag event → move (group moves together)</div>
        <div>Drag bottom edge → resize</div>
        <div>Click amber bracket → manage group</div>
        <div>Double-click → edit / delete</div>
      </div>
    </div>
  );
}

/* ══ NameGroupModal ══════════════════════════════════════════ */
function NameGroupModal({ count, onSave, onCancel }) {
  const [name, setName] = useState("");
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.88)", zIndex:400, display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ background:"#09091a", border:"1px solid #f59e0b44", borderRadius:12, padding:28, width:340, maxWidth:"90vw", fontFamily:"'DM Mono',monospace" }}>
        <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:"15px", marginBottom:6 }}>Name this group</div>
        <p style={{ fontSize:"11px", color:"#33334d", marginBottom:18 }}>{count} events will always move together.</p>
        <input ref={ref} value={name} onChange={e=>setName(e.target.value)}
          onKeyDown={e=>{ if(e.key==="Enter") onSave(name); if(e.key==="Escape") onCancel(); }}
          placeholder="e.g. Evening Routine"
          style={{ width:"100%", background:"#0c0c1e", border:"1px solid #1f1f3a", borderRadius:6, padding:"10px 12px", fontSize:"13px", color:"#e2e8f0", marginBottom:16, outline:"none" }} />
        <div style={{ display:"flex", gap:8 }}>
          <button onClick={()=>onSave(name)} style={{ flex:1, background:"#f59e0b", color:"#000", padding:"10px", borderRadius:6, fontFamily:"inherit", fontSize:"13px", fontWeight:600, cursor:"pointer", border:"none" }}>⊞ Create Group</button>
          <button onClick={onCancel} style={{ background:"#12122a", color:"#555", padding:"10px 14px", borderRadius:6, fontFamily:"inherit", fontSize:"13px", cursor:"pointer", border:"1px solid #1f1f3a" }}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

/* ══ GroupMenu ═══════════════════════════════════════════════ */
function GroupMenu({ name, x, y, onClose, onDissolve, onRename }) {
  const [renaming, setRenaming] = useState(false);
  const [val, setVal] = useState(name);
  const ref = useRef(null);
  useEffect(() => {
    function h(e) { if (!e.target.closest(".gm")) onClose(); }
    setTimeout(() => window.addEventListener("mousedown", h), 0);
    return () => window.removeEventListener("mousedown", h);
  }, [onClose]);
  useEffect(() => { if (renaming) ref.current?.focus(); }, [renaming]);
  const sx = Math.min(x, window.innerWidth - 214);
  const sy = Math.min(y, window.innerHeight - 130);
  return (
    <div className="gm" style={{ position:"fixed", left:sx, top:sy, width:208, background:"#0e0e20", border:"1px solid #f59e0b44", borderRadius:9, boxShadow:"0 8px 32px #000", zIndex:500, overflow:"hidden", fontFamily:"'DM Mono',monospace" }}>
      <div style={{ padding:"9px 12px 7px", borderBottom:"1px solid #1f1f3a" }}>
        <div style={{ fontSize:"9px", color:"#f59e0b", marginBottom:2 }}>GROUP</div>
        <div style={{ fontSize:"12px", fontWeight:500, color:"#e2e8f0", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{name}</div>
      </div>
      {renaming ? (
        <div style={{ padding:"10px 12px" }}>
          <input ref={ref} value={val} onChange={e=>setVal(e.target.value)}
            onKeyDown={e=>{ if(e.key==="Enter") onRename(val); if(e.key==="Escape") setRenaming(false); }}
            style={{ width:"100%", background:"#12122a", border:"1px solid #1f1f3a", borderRadius:5, padding:"6px 8px", fontSize:"12px", color:"#e2e8f0", outline:"none", marginBottom:8 }} />
          <div style={{ display:"flex", gap:6 }}>
            <button onClick={()=>onRename(val)} style={{ flex:1, background:"#3b82f6", color:"#fff", border:"none", borderRadius:5, padding:"6px", fontSize:"11px", cursor:"pointer", fontFamily:"inherit" }}>Save</button>
            <button onClick={()=>setRenaming(false)} style={{ background:"#1a1a30", color:"#666", border:"1px solid #1f1f3a", borderRadius:5, padding:"6px 10px", fontSize:"11px", cursor:"pointer", fontFamily:"inherit" }}>✕</button>
          </div>
        </div>
      ) : (
        <div>
          <button onClick={()=>setRenaming(true)} style={{ display:"block", width:"100%", textAlign:"left", background:"none", border:"none", borderBottom:"1px solid #12122a", padding:"9px 12px", fontSize:"11px", color:"#94a3b8", cursor:"pointer", fontFamily:"inherit" }}
            onMouseEnter={e=>e.currentTarget.style.background="#12122a"} onMouseLeave={e=>e.currentTarget.style.background="none"}>✎ Rename</button>
          <button onClick={onDissolve} style={{ display:"block", width:"100%", textAlign:"left", background:"none", border:"none", padding:"9px 12px", fontSize:"11px", color:"#f87171", cursor:"pointer", fontFamily:"inherit" }}
            onMouseEnter={e=>e.currentTarget.style.background="#1a0a0a"} onMouseLeave={e=>e.currentTarget.style.background="none"}>✕ Dissolve group</button>
        </div>
      )}
    </div>
  );
}

/* ══ EventModal ══════════════════════════════════════════════ */
function EventModal({ modal, weekDates, weekKeys, onClose, onSave, onDelete, onUngroup }) {
  const isEdit = modal.type === "edit";
  const [f, setF] = useState(() => isEdit
    ? { id:modal.event.id, title:modal.event.title, cat:modal.event.cat, start:modal.event.start, dur:modal.event.dur, dk:modal.event.dk, gid:modal.event.gid, notes:modal.event.notes||"" }
    : { title:"", cat:"work", start:modal.start??9, dur:1, dk:modal.dk??weekKeys[0], gid:null, notes:"" }
  );
  const set = (k,v) => setF(p => ({ ...p, [k]:v }));
  const inp = { width:"100%", background:"#0c0c1e", border:"1px solid #1f1f3a", borderRadius:6, padding:"8px 10px", fontSize:"12px", marginBottom:12, color:"#e2e8f0" };
  const lbl = { display:"block", fontSize:"10px", color:"#33334d", marginBottom:4 };
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.88)", zIndex:300, display:"flex", alignItems:"center", justifyContent:"center" }} onClick={onClose}>
      <div style={{ background:"#09091a", border:"1px solid #1f1f3a", borderRadius:12, padding:24, width:360, maxWidth:"92vw", fontFamily:"'DM Mono',monospace" }} onClick={e=>e.stopPropagation()}>
        <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:"14px", marginBottom:16 }}>{isEdit?"Edit Event":"New Event"}</div>
        <label style={lbl}>Title</label>
        <input value={f.title} onChange={e=>set("title",e.target.value)} autoFocus style={inp} placeholder="e.g. Gym"/>
        <label style={lbl}>Category</label>
        <select value={f.cat} onChange={e=>set("cat",e.target.value)} style={inp}>
          {Object.entries(CATS).map(([k,v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:12 }}>
          <div>
            <label style={lbl}>Start</label>
            <select value={f.start} onChange={e=>set("start",parseFloat(e.target.value))} style={{...inp,marginBottom:0}}>
              {Array.from({length:17*4},(_,i)=>6+i*.25).map(t=><option key={t} value={t}>{fmt(t)}</option>)}
            </select>
          </div>
          <div>
            <label style={lbl}>Duration</label>
            <select value={f.dur} onChange={e=>set("dur",parseFloat(e.target.value))} style={{...inp,marginBottom:0}}>
              {[.25,.5,.75,1,1.5,2,2.5,3,3.5,4,5,6].map(d=><option key={d} value={d}>{d<1?`${d*60}min`:`${d}h`}</option>)}
            </select>
          </div>
        </div>
        <label style={lbl}>Day</label>
        <div style={{ display:"flex", gap:3, marginBottom:14 }}>
          {weekDates.map((date, i) => {
            const wk = weekKeys[i], isActive = f.dk === wk, isToday = wk === TODAY;
            return (
              <button key={wk} onClick={() => set("dk", wk)}
                style={{ flex:1, background:isActive?"#3b82f6":"#12122a", color:isActive?"#fff":isToday?"#3B82F6":"#555", padding:"5px 2px", borderRadius:4, fontFamily:"inherit", border:`1px solid ${isActive?"#3b82f6":isToday?"#3B82F640":"#1f1f3a"}`, cursor:"pointer", textAlign:"center", lineHeight:1.4 }}>
                <div style={{ fontSize:"8px" }}>{DAYS[i]}</div>
                <div style={{ fontSize:"11px", fontWeight:isActive?700:400 }}>{date.getDate()}</div>
              </button>
            );
          })}
        </div>
        <label style={lbl}>Notes</label>
        <textarea value={f.notes} onChange={e=>set("notes",e.target.value)} placeholder="Add notes…" rows={3}
          style={{ ...inp, resize:"vertical", minHeight:60, lineHeight:1.5, marginBottom:18 }} />
        <div style={{ display:"flex", gap:7 }}>
          <button onClick={() => f.title && onSave(f)}
            style={{ flex:1, background:"#3b82f6", color:"#fff", padding:"9px", borderRadius:6, fontFamily:"inherit", fontSize:"12px", cursor:"pointer", border:"none" }}>
            {isEdit?"Save Changes":"Add Event"}
          </button>
          {isEdit && f.gid && <button onClick={() => onUngroup(f.id)} style={{ background:"#12122a", color:"#f59e0b", padding:"9px 10px", borderRadius:6, fontFamily:"inherit", fontSize:"11px", border:"1px solid #1f1f3a", cursor:"pointer" }}>⊟</button>}
          {isEdit && <button onClick={() => onDelete(f.id)} style={{ background:"#12122a", color:"#f87171", padding:"9px 10px", borderRadius:6, fontFamily:"inherit", fontSize:"11px", border:"1px solid #1f1f3a", cursor:"pointer" }}>🗑</button>}
          <button onClick={onClose} style={{ background:"#12122a", color:"#444", padding:"9px 10px", borderRadius:6, fontFamily:"inherit", fontSize:"11px", border:"1px solid #1f1f3a", cursor:"pointer" }}>✕</button>
        </div>
      </div>
    </div>
  );
}

/* ══ PresetBuilder ═══════════════════════════════════════════ */
function PresetBuilder({ onSave, onCancel }) {
  const [name, setName] = useState("");
  const [items, setItems] = useState([{ title:"", cat:"work", dur:1 }]);
  const nameRef = useRef(null);
  useEffect(() => nameRef.current?.focus(), []);
  const add    = () => setItems(p => [...p, { title:"", cat:"work", dur:1 }]);
  const remove = i => setItems(p => p.filter((_,j) => j !== i));
  const upd    = (i,k,v) => setItems(p => p.map((it,j) => j===i ? {...it,[k]:v} : it));
  const move   = (i,d) => setItems(p => { const n=[...p]; const j=i+d; if(j<0||j>=n.length) return p; [n[i],n[j]]=[n[j],n[i]]; return n; });
  const total  = items.reduce((s,it) => s+it.dur, 0);
  const DURS   = [.25,.5,.75,1,1.5,2,2.5,3,3.5,4,4.5,5];
  const inp    = { background:"#0c0c1e", border:"1px solid #1f1f3a", borderRadius:5, padding:"6px 9px", fontSize:"12px", color:"#e2e8f0", outline:"none" };
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.92)", zIndex:300, display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ background:"#09091a", border:"1px solid #4c1d95", borderRadius:12, padding:24, width:540, maxWidth:"94vw", maxHeight:"90vh", display:"flex", flexDirection:"column", fontFamily:"'DM Mono',monospace" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:18 }}>
          <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:"15px" }}>⚡ Build Preset</div>
          <div style={{ fontSize:"10px", color:"#33334d" }}>Total: {total<1?`${total*60}min`:`${total}h`}</div>
        </div>
        <div style={{ marginBottom:16 }}>
          <label style={{ display:"block", fontSize:"10px", color:"#33334d", marginBottom:4 }}>Preset name</label>
          <input ref={nameRef} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Full Work Day" style={{...inp,width:"100%"}}/>
        </div>
        <div style={{ fontSize:"10px", color:"#33334d", marginBottom:8 }}>Events (in order)</div>
        <div style={{ overflowY:"auto", flex:1, marginBottom:14 }}>
          {items.map((it,i) => {
            const cc = CATS[it.cat] || CATS.personal;
            return (
              <div key={i} style={{ display:"grid", gridTemplateColumns:"1fr 110px 80px 60px", gap:6, marginBottom:7, alignItems:"center" }}>
                <input value={it.title} onChange={e=>upd(i,"title",e.target.value)} placeholder={`Event ${i+1}`} style={inp}/>
                <select value={it.cat} onChange={e=>upd(i,"cat",e.target.value)} style={{...inp,background:cc.bg,color:cc.color,border:`1px solid ${cc.color}55`}}>
                  {Object.entries(CATS).map(([k,v])=><option key={k} value={k} style={{background:"#0c0c1e",color:v.color}}>{v.label}</option>)}
                </select>
                <select value={it.dur} onChange={e=>upd(i,"dur",parseFloat(e.target.value))} style={inp}>
                  {DURS.map(d=><option key={d} value={d}>{d<1?`${d*60}min`:`${d}h`}</option>)}
                </select>
                <div style={{ display:"flex", gap:3 }}>
                  <button onClick={()=>move(i,-1)} disabled={i===0} style={{ background:"#12122a", border:"1px solid #1f1f3a", borderRadius:4, color:i===0?"#333":"#888", cursor:i===0?"default":"pointer", padding:"4px 6px", fontSize:"10px", fontFamily:"inherit" }}>↑</button>
                  <button onClick={()=>move(i,1)} disabled={i===items.length-1} style={{ background:"#12122a", border:"1px solid #1f1f3a", borderRadius:4, color:i===items.length-1?"#333":"#888", cursor:i===items.length-1?"default":"pointer", padding:"4px 6px", fontSize:"10px", fontFamily:"inherit" }}>↓</button>
                  <button onClick={()=>remove(i)} disabled={items.length===1} style={{ background:"#1a0a0a", border:"1px solid #3a1010", borderRadius:4, color:items.length===1?"#422":"#f87171", cursor:items.length===1?"default":"pointer", padding:"4px 6px", fontSize:"10px", fontFamily:"inherit" }}>✕</button>
                </div>
              </div>
            );
          })}
          <button onClick={add} style={{ background:"#0c0c1e", border:"1px dashed #1f1f3a", borderRadius:6, color:"#33334d", cursor:"pointer", padding:"7px", width:"100%", fontSize:"11px", fontFamily:"inherit", marginTop:4 }}>+ Add event</button>
        </div>
        {items.some(it=>it.title.trim()) && (
          <div style={{ marginBottom:14, padding:"10px 12px", background:"#0c0c1e", borderRadius:7, border:"1px solid #1f1f3a" }}>
            <div style={{ fontSize:"9px", color:"#33334d", marginBottom:6 }}>PREVIEW</div>
            <div style={{ display:"flex", gap:5, flexWrap:"wrap" }}>
              {items.filter(it=>it.title.trim()).map((it,i)=>{ const cc=CATS[it.cat]; return <span key={i} style={{ background:cc.bg, border:`1px solid ${cc.color}44`, color:cc.color, fontSize:"9px", padding:"2px 8px", borderRadius:4 }}>{it.title} · {it.dur<1?`${it.dur*60}min`:`${it.dur}h`}</span>; })}
            </div>
          </div>
        )}
        <div style={{ display:"flex", gap:8 }}>
          <button onClick={()=>{ const v=items.filter(it=>it.title.trim()); if(v.length) onSave(name||"My Preset",v); }}
            style={{ flex:1, background:"#4c1d95", color:"#fff", border:"none", borderRadius:6, padding:"10px", fontSize:"12px", fontFamily:"inherit", cursor:"pointer", fontWeight:600 }}>Save Preset</button>
          <button onClick={onCancel} style={{ background:"#12122a", color:"#555", border:"1px solid #1f1f3a", borderRadius:6, padding:"10px 16px", fontSize:"12px", fontFamily:"inherit", cursor:"pointer" }}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
