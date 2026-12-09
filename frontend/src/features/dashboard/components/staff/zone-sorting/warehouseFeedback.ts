/**
 * Shared styling, audio feedback, and formatting helpers for Warehouse Crate Sorting UI.
 */

export type WarehouseStorageType = 'FROZEN' | 'FRAGILE' | 'NORMAL';

export type ScanFeedbackKind = 'success' | 'already' | 'exception' | 'error';

export const STORAGE_TYPE_THEME: Record<
  WarehouseStorageType,
  {
    prefix: 'DL' | 'DV' | 'TH';
    label: string;
    shortLabel: string;
    cardDarkBg: string;
    cardDarkBorder: string;
    codeText: string;
    badgeLight: string;
    badgeDark: string;
    columnHeaderBg: string;
    columnBorder: string;
  }
> = {
  FROZEN: {
    prefix: 'DL',
    label: 'Đông lạnh (DL)',
    shortLabel: 'Đông lạnh',
    cardDarkBg: 'bg-sky-950/90',
    cardDarkBorder: 'border-sky-400/70 ring-2 ring-sky-400/30',
    codeText: 'text-sky-300',
    badgeLight: 'bg-sky-100 text-sky-800 border-sky-300',
    badgeDark: 'bg-sky-500/20 text-sky-200 border-sky-400/50',
    columnHeaderBg: 'bg-sky-950/80 border-sky-500/40 text-sky-200',
    columnBorder: 'border-sky-500/30 bg-sky-950/20',
  },
  FRAGILE: {
    prefix: 'DV',
    label: 'Dễ vỡ (DV)',
    shortLabel: 'Dễ vỡ',
    cardDarkBg: 'bg-orange-950/90',
    cardDarkBorder: 'border-orange-400/70 ring-2 ring-orange-400/30',
    codeText: 'text-orange-300',
    badgeLight: 'bg-orange-100 text-orange-800 border-orange-300',
    badgeDark: 'bg-orange-500/20 text-orange-200 border-orange-400/50',
    columnHeaderBg: 'bg-orange-950/80 border-orange-500/40 text-orange-200',
    columnBorder: 'border-orange-500/30 bg-orange-950/20',
  },
  NORMAL: {
    prefix: 'TH',
    label: 'Thường (TH)',
    shortLabel: 'Thường',
    cardDarkBg: 'bg-slate-800/95',
    cardDarkBorder: 'border-slate-400/60 ring-2 ring-slate-400/25',
    codeText: 'text-slate-100',
    badgeLight: 'bg-slate-100 text-slate-800 border-slate-300',
    badgeDark: 'bg-slate-600/30 text-slate-200 border-slate-400/50',
    columnHeaderBg: 'bg-slate-800/90 border-slate-600/60 text-slate-200',
    columnBorder: 'border-slate-700/70 bg-slate-900/40',
  },
};

export function normalizeStorageType(raw?: string | null): WarehouseStorageType {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'FROZEN' || upper === 'DL') return 'FROZEN';
  if (upper === 'FRAGILE' || upper === 'DV') return 'FRAGILE';
  return 'NORMAL';
}

export function extractShortToteCode(toteCode?: string | null): string {
  const clean = String(toteCode || '').trim();
  const match = clean.match(/-(DL|DV|TH)-(\d{3,})$/i);
  if (match) {
    return `${match[1].toUpperCase()}-${match[2]}`;
  }
  return clean;
}

export function formatOpenDuration(openedAtIso?: string | null, nowMs: number = Date.now()): {
  minutes: number;
  seconds: number;
  label: string;
} {
  if (!openedAtIso) {
    return { minutes: 0, seconds: 0, label: '00:00' };
  }
  const openedMs = new Date(openedAtIso).getTime();
  if (!Number.isFinite(openedMs)) {
    return { minutes: 0, seconds: 0, label: '00:00' };
  }
  const diffSec = Math.max(0, Math.floor((nowMs - openedMs) / 1000));
  const minutes = Math.floor(diffSec / 60);
  const seconds = diffSec % 60;
  const label = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return { minutes, seconds, label };
}

export const PACKING_EXCEPTION_REASON_LABELS: Record<string, string> = {
  NOT_FOUND: 'Không tìm thấy đơn',
  MISSING_WEIGHT: 'Thiếu cân nặng',
  MISSING_DIMENSIONS: 'Thiếu kích thước',
  OVERSIZED: 'Quá khổ sọt',
  OVERWEIGHT: 'Quá tải sọt',
};

export function getPackingExceptionReasonLabel(reasonCode?: string | null): string {
  const key = String(reasonCode || '').trim().toUpperCase();
  return PACKING_EXCEPTION_REASON_LABELS[key] || 'Ngoại lệ đóng gói';
}

export const WAREHOUSE_CONNECTION_ERROR_MSG =
  'Không kết nối được máy chủ. Kiểm tra mạng và thử lại.';

export const WAREHOUSE_UNKNOWN_ERROR_MSG =
  'Đã có lỗi xảy ra. Vui lòng thử lại hoặc báo quản lý kho.';

let sharedAudioCtx: AudioContext | null = null;
let audioUnlocked = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Unlock browser AudioContext explicitly (e.g. "Bắt đầu ca quét" button or first click/keydown)
 * so hands-free camera scanning can play feedback tones reliably.
 * Never throws if AudioContext is blocked by browser policy.
 */
export async function unlockScanAudio(playConfirmationChime: boolean = false): Promise<boolean> {
  try {
    const ctx = getAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    audioUnlocked = ctx.state === 'running';
    if (audioUnlocked && playConfirmationChime) {
      playScanTone('success');
    }
    return audioUnlocked;
  } catch {
    return false;
  }
}

export function isScanAudioUnlocked(): boolean {
  try {
    return audioUnlocked || sharedAudioCtx?.state === 'running';
  } catch {
    return false;
  }
}

/**
 * Play distinct short Web Audio feedback tones for warehouse barcode scanning:
 * - success: bright ascending two-tone chime
 * - already: neutral double soft beep (already in crate)
 * - exception: sharp descending warning buzz (422 packing exception)
 * - error: low buzz (network/system error)
 */
export function playScanTone(kind: ScanFeedbackKind): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const playBeep = (
      freq: number,
      startOffset: number,
      duration: number,
      type: OscillatorType = 'sine',
      gainVal: number = 0.16
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(gainVal, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration);
    };

    if (kind === 'success') {
      playBeep(880, 0, 0.11, 'sine', 0.16);
      playBeep(1240, 0.11, 0.16, 'sine', 0.18);
    } else if (kind === 'already') {
      playBeep(560, 0, 0.1, 'triangle', 0.14);
      playBeep(560, 0.13, 0.1, 'triangle', 0.14);
    } else if (kind === 'exception') {
      playBeep(360, 0, 0.16, 'sawtooth', 0.12);
      playBeep(250, 0.17, 0.22, 'sawtooth', 0.12);
    } else {
      playBeep(190, 0, 0.28, 'square', 0.1);
    }
  } catch {
    // Ignore audio playback errors on restricted environments
  }
}
