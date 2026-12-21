/** 无限画布执行投影：收敛忙碌/终态/远端编号，跨板保留真任务，拦截迟到事件。 */
import recovery from '../../shared/infinite-recovery.cjs';
const HARD_TERMINAL = new Set(['done', 'error', 'interrupted', 'cancelled', 'prompted', 'idle']);
const EVENT_TERMINAL = new Set(['done', 'error', 'prompted', 'interrupted', 'cancelled']);
const BUSY_FIELDS = { isBusy: false, busyText: '', busyPercent: null, busyStage: '' };
export const clearBusyPatch = (extra = {}) => ({ ...BUSY_FIELDS, ...extra });

// 重启/恢复投影：无远端编号的孤立 running 改为「已中断待核实」，有编号只读续查。
export function projectRestoredNodeData(nodeData, { now = Date.now(), base = null } = {}) {
  const raw = nodeData && typeof nodeData === 'object' ? { ...nodeData } : {};
  const res = base || recovery.reconcileRestoredNodeData(raw, { now });
  if (!res.changed) {
    const staleBusy = raw.isBusy || raw.busyText || raw.busyStage || raw.busyPercent != null || raw.remoteTask;
    if (HARD_TERMINAL.has(String(raw.status || '')) && staleBusy) {
      return { changed: true, reason: 'terminal_cleanup', data: { ...raw, ...clearBusyPatch(), remoteTask: null } };
    }
    return res;
  }
  if (res.reason !== 'zombie_busy') return res;
  return {
    changed: true,
    reason: 'interrupted',
    data: { ...raw, ...clearBusyPatch(), status: 'interrupted', errorText: '', remoteTask: null, interruptedReason: 'restart_orphan' },
  };
}

// 进度事件投影：终态/取消后锁住，迟到事件不可覆盖；终态/远端 pending 均清忙碌字段。
export function projectProgressEvent(currentData, ev, { locked = false } = {}) {
  const d = currentData || {};
  const msg = String(ev?.message || ev?.progressText || '').trim();
  const stage = String(ev?.stage || ev?.phase || '').trim();
  const rawPct = typeof ev?.progress === 'number' ? ev.progress : (typeof ev?.percent === 'number' ? ev.percent : (typeof ev?.progressPercent === 'number' ? ev.progressPercent : null));
  const hasPct = ev?.progress !== undefined || ev?.percent !== undefined || ev?.progressPercent !== undefined;
  const pct = rawPct !== null && Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : null;
  const status = String(ev?.status || '');
  const forceRunning = status === 'running' || ev?.isBusy === true;
  const forcePending = status === 'remote_pending';
  const forceTerminal = EVENT_TERMINAL.has(status);
  if (!msg && !stage && !hasPct && !forceRunning && !forcePending && !forceTerminal) return null;
  if (locked && !forceTerminal) return null;
  const curActive = Boolean(d.isBusy || d.status === 'running' || d.status === 'queued' || d.status === 'remote_pending');
  if (!curActive && !forceRunning && !forcePending && !forceTerminal) return null;
  const patch = {};
  if (forcePending) Object.assign(patch, clearBusyPatch({ status: 'remote_pending', errorText: '' }));
  else if (forceRunning) Object.assign(patch, { isBusy: true, status: 'running', errorText: '' });
  else if (forceTerminal) Object.assign(patch, clearBusyPatch({ status, remoteTask: null, errorText: status === 'error' && msg ? msg : '' }));
  if (forcePending && ev.remoteTask) patch.remoteTask = ev.remoteTask;
  if (forceRunning && ev.remoteTask !== undefined) patch.remoteTask = ev.remoteTask;
  if (!forceTerminal && !forcePending) {
    if (msg) patch.busyText = msg;
    if (stage) patch.busyStage = stage;
    if (hasPct) patch.busyPercent = pct !== null ? pct : (stage === 'retrying' ? (d.busyPercent ?? null) : null);
  }
  return Object.keys(patch).some((k) => d[k] !== patch[k]) ? patch : null;
}

export function createExecutionProjection() {
  const live = new Map();
  const locked = new Set();
  const keyOf = (b, n) => `${b || 'default-board'}::${n || ''}`;
  const runningPatch = (p) => p.isBusy === true || p.status === 'running' || p.status === 'queued';
  return {
    keyOf,
    begin(b, n, token, data) {
      locked.delete(keyOf(b, n));
      live.set(keyOf(b, n), { token: String(token || ''), data: { ...(data || {}) } });
    },
    hasLive(b, n, token) {
      const rec = live.get(keyOf(b, n));
      return Boolean(rec && !String(rec.token || '').startsWith('cancelled_') && (!token || rec.token === token));
    },
    getLiveData(b, n) {
      const rec = live.get(keyOf(b, n));
      return rec ? { ...rec.data } : null;
    },
    observePatch(b, n, patch = {}) {
      const key = keyOf(b, n);
      if (Object.prototype.hasOwnProperty.call(patch, 'status') && HARD_TERMINAL.has(String(patch.status || '')) && patch.isBusy !== true) {
        live.delete(key); locked.add(key); return;
      }
      if (runningPatch(patch)) locked.delete(key);
      const rec = live.get(key);
      if (rec) rec.data = { ...rec.data, ...patch };
    },
    endLive(b, n) { live.delete(keyOf(b, n)); locked.add(keyOf(b, n)); },
    isLocked(b, n) { return locked.has(keyOf(b, n)); },
    unlock(b, n) { locked.delete(keyOf(b, n)); },
    clear() { live.clear(); locked.clear(); },
  };
}
