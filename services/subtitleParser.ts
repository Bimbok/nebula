export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export const SUPPORTED_SUBTITLE_EXTENSIONS = [
  'srt', 'vtt', 'ass', 'ssa', 'sbv', 'sub', 'lrc', 'ttml', 'dfxp', 'xml',
];

function normalizeSubtitleText(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

export function convertSrtToVtt(srtText: string): string {
  const normalized = normalizeSubtitleText(srtText).replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return 'WEBVTT\n\n' + normalized + '\n';
}

// ASS/SSA -> WebVTT. Dialogue text is preserved while advanced positioning/style overrides are simplified.
export function convertAssToVtt(assText: string): string {
  const lines = normalizeSubtitleText(assText).split('\n');
  let eventFields: string[] = [];
  const cues: string[] = [];
  const toTime = (value: string): string | null => {
    const m = value.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[.](\d{1,2})$/);
    if (!m) return null;
    return m[1].padStart(2, '0') + ':' + m[2] + ':' + m[3] + '.' + m[4].padEnd(2, '0').slice(0, 2) + '0';
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\[Events\]/i.test(line)) { eventFields = []; continue; }
    if (/^\[/.test(line)) { eventFields = []; continue; }
    if (/^Format\s*:/i.test(line) && eventFields.length === 0) {
      eventFields = line.slice(line.indexOf(':') + 1).split(',').map((x) => x.trim().toLowerCase());
      continue;
    }
    if (!/^Dialogue\s*:/i.test(line) || eventFields.length === 0) continue;
    const values = line.slice(line.indexOf(':') + 1).trim().split(',');
    if (values.length < eventFields.length) continue;
    const fields: Record<string, string> = {};
    eventFields.forEach((field, i) => {
      fields[field] = i === eventFields.length - 1 ? values.slice(i).join(',') : values[i] ?? '';
    });
    const start = toTime(fields.start || '');
    const end = toTime(fields.end || '');
    const text = (fields.text || '')
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' ')
      .replace(/<[^>]*>/g, '')
      .trim();
    if (start && end && text) cues.push(start + ' --> ' + end + '\n' + text);
  }
  return 'WEBVTT\n\n' + cues.join('\n\n') + (cues.length ? '\n\n' : '');
}

// YouTube SBV format: 0:00:01.000,0:00:04.000 followed by text.
export function convertSbvToVtt(input: string): string {
  const lines = normalizeSubtitleText(input).split('\n');
  const cues: string[] = [];
  for (let i = 0; i < lines.length;) {
    const m = lines[i].trim().match(/^(\d{1,2}:\d{2}:\d{2}\.\d{3}),(\d{1,2}:\d{2}:\d{2}\.\d{3})$/);
    if (!m) { i++; continue; }
    const text: string[] = [];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^\d{1,2}:\d{2}:\d{2}\.\d{3},\d{1,2}:\d{2}:\d{2}\.\d{3}$/.test(lines[i].trim())
    ) {
      text.push(lines[i++]);
    }
    if (text.length) cues.push(m[1] + ' --> ' + m[2] + '\n' + text.join('\n'));
  }
  return 'WEBVTT\n\n' + cues.join('\n\n') + (cues.length ? '\n\n' : '');
}

// MicroDVD .sub uses frame numbers (25 fps default).
export function convertMicroDvdToVtt(input: string): string {
  const cues: string[] = [];
  const time = (frame: number) => {
    const ms = Math.max(0, Math.round((frame / 25) * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return (
      String(h).padStart(2, '0') + ':' +
      String(m).padStart(2, '0') + ':' +
      String(s).padStart(2, '0') + '.' +
      String(ms % 1000).padStart(3, '0')
    );
  };
  for (const line of normalizeSubtitleText(input).split('\n')) {
    const m = line.match(/^\{(\d+)\}\{(\d+)\}(.*)$/);
    if (!m) continue;
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (end <= start) continue;
    const text = m[3].replace(/\|/g, '\n').replace(/\{[^}]*\}/g, '').trim();
    if (text) cues.push(time(start) + ' --> ' + time(end) + '\n' + text);
  }
  return 'WEBVTT\n\n' + cues.join('\n\n') + (cues.length ? '\n\n' : '');
}

export function convertLrcToVtt(input: string): string {
  const entries: { time: number; text: string }[] = [];
  for (const line of normalizeSubtitleText(input).split('\n')) {
    const tags = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const text = line.replace(/\[[^\]]+\]/g, '').trim();
    if (!text) continue;
    for (const tag of tags) {
      const fraction = tag[3] || '0';
      const millis =
        fraction.length === 3
          ? Number(fraction)
          : fraction.length === 2
          ? Number(fraction) * 10
          : Number(fraction) * 100;
      entries.push({ time: Number(tag[1]) * 60 + Number(tag[2]) + millis / 1000, text });
    }
  }
  entries.sort((a, b) => a.time - b.time);
  const fmt = (seconds: number) => {
    const ms = Math.max(0, Math.round(seconds * 1000));
    return (
      String(Math.floor(ms / 3600000)).padStart(2, '0') + ':' +
      String(Math.floor(ms / 60000) % 60).padStart(2, '0') + ':' +
      String(Math.floor(ms / 1000) % 60).padStart(2, '0') + '.' +
      String(ms % 1000).padStart(3, '0')
    );
  };
  const cues = entries
    .map((entry, i) => {
      const end = entries[i + 1]?.time ?? entry.time + 5;
      return end > entry.time ? fmt(entry.time) + ' --> ' + fmt(end) + '\n' + entry.text : '';
    })
    .filter(Boolean);
  return 'WEBVTT\n\n' + cues.join('\n\n') + (cues.length ? '\n\n' : '');
}

export function convertTtmlToVtt(input: string): string {
  try {
    const doc = new DOMParser().parseFromString(normalizeSubtitleText(input), 'application/xml');
    if (doc.querySelector('parsererror')) return 'WEBVTT\n\n';
    const toSeconds = (value: string | null) => {
      if (!value) return null;
      const v = value.trim();
      const clock = v.match(/^(\d{1,2}:)?(\d{2}):(\d{2})(?:[.,](\d+))?$/);
      if (clock) {
        const parts = v.split(':');
        const sec = Number(parts.pop());
        const min = Number(parts.pop());
        const hour = parts.length ? Number(parts.pop()) : 0;
        const frac = v.match(/[.,](\d+)$/)?.[1] || '';
        return hour * 3600 + min * 60 + sec + (frac ? Number('0.' + frac) : 0);
      }
      const offset = v.match(/^(\d+(?:\.\d+)?)(h|m|s|ms)$/);
      if (offset) {
        return Number(offset[1]) * ({ h: 3600, m: 60, s: 1, ms: 0.001 } as Record<string, number>)[offset[2]];
      }
      return null;
    };
    const fmt = (seconds: number) => {
      const ms = Math.max(0, Math.round(seconds * 1000));
      return (
        String(Math.floor(ms / 3600000)).padStart(2, '0') + ':' +
        String(Math.floor(ms / 60000) % 60).padStart(2, '0') + ':' +
        String(Math.floor(ms / 1000) % 60).padStart(2, '0') + '.' +
        String(ms % 1000).padStart(3, '0')
      );
    };
    const cues: string[] = [];
    for (const p of Array.from(doc.getElementsByTagNameNS('*', 'p'))) {
      const start = toSeconds(p.getAttribute('begin'));
      const explicitEnd = toSeconds(p.getAttribute('end'));
      const duration = toSeconds(p.getAttribute('dur'));
      const end = explicitEnd ?? (start !== null && duration !== null ? start + duration : null);
      const text = (p.textContent || '').replace(/\s+/g, ' ').trim();
      if (start !== null && end !== null && end > start && text) {
        cues.push(fmt(start) + ' --> ' + fmt(end) + '\n' + text);
      }
    }
    return 'WEBVTT\n\n' + cues.join('\n\n') + (cues.length ? '\n\n' : '');
  } catch {
    return 'WEBVTT\n\n';
  }
}

export function convertSubtitleToVtt(fileName: string, input: string): string {
  const extension = fileName.split('.').pop()?.toLowerCase() || '';
  const content = normalizeSubtitleText(input);
  if (extension === 'srt') return convertSrtToVtt(content);
  if (extension === 'ass' || extension === 'ssa') return convertAssToVtt(content);
  if (extension === 'sbv') return convertSbvToVtt(content);
  if (extension === 'sub') return content.startsWith('WEBVTT') ? content : convertMicroDvdToVtt(content);
  if (extension === 'lrc') return convertLrcToVtt(content);
  if (['ttml', 'dfxp', 'xml'].includes(extension)) return convertTtmlToVtt(content);
  if (extension === 'vtt') return content;
  return 'WEBVTT\n\n';
}

function parseVttTimestamp(str: string): number {
  if (!str) return 0;
  const clean = str.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    return (parseFloat(parts[0]) || 0) * 3600 + (parseFloat(parts[1]) || 0) * 60 + (parseFloat(parts[2]) || 0);
  }
  if (parts.length === 2) {
    return (parseFloat(parts[0]) || 0) * 60 + (parseFloat(parts[1]) || 0);
  }
  return parseFloat(parts[0]) || 0;
}

export function parseWebVttCues(vttText: string): SubtitleCue[] {
  if (!vttText || typeof vttText !== 'string') return [];
  const cues: SubtitleCue[] = [];
  const lines = vttText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  let i = 0;
  while (i < lines.length) {
    if (lines[i].includes('-->')) break;
    i++;
  }

  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.includes('-->')) {
      const arrowIdx = line.indexOf('-->');
      const startStr = line.substring(0, arrowIdx).trim().split(/\s+/)[0];
      const endPart = line.substring(arrowIdx + 3).trim();
      const endStr = endPart.split(/\s+/)[0];

      const start = parseVttTimestamp(startStr);
      const end = parseVttTimestamp(endStr);

      i++;
      const textLines: string[] = [];
      while (i < lines.length) {
        const textLine = lines[i].trim();
        if (textLine === '') break;
        if (textLine.includes('-->')) {
          if (textLines.length > 0 && /^\d+$/.test(textLines[textLines.length - 1])) {
            textLines.pop();
          }
          break;
        }
        const cleaned = textLine
          .replace(/<[^>]+>/g, '')
          .replace(/\{[^}]+\}/g, '')
          .trim();
        if (cleaned.length > 0) textLines.push(cleaned);
        i++;
      }

      if (textLines.length > 0 && end > start) {
        cues.push({ start, end, text: textLines.join('\n') });
      }
    } else {
      i++;
    }
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export function findActiveCueText(cues: SubtitleCue[], time: number): string | null {
  if (!cues || cues.length === 0 || time < 0) return null;
  const active: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (time >= cue.start && time <= cue.end) {
      active.push(cue.text);
    } else if (cue.start > time + 5) {
      break;
    }
  }
  return active.length > 0 ? active.join('\n') : null;
}
