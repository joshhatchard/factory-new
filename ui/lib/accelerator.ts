// A key press as an Electron accelerator, or null if it cannot be a shortcut.
// Needs a modifier other than Shift, except for function keys.
export interface KeyPress {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const NAMED: Record<string, string> = { Space: 'Space', Period: '.', Comma: ',', Slash: '/' };

export function toAccelerator(press: KeyPress): string | null {
  const { code } = press;
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3)
    : /^Digit\d$/.test(code) ? code.slice(5)
    : /^F\d{1,2}$/.test(code) ? code
    : NAMED[code];
  if (!key) return null;
  const mods = [press.metaKey && 'Command', press.ctrlKey && 'Control', press.altKey && 'Alt', press.shiftKey && 'Shift'].filter(Boolean);
  if (!mods.some((m) => m !== 'Shift') && !/^F\d/.test(key)) return null;
  return [...mods, key].join('+');
}
