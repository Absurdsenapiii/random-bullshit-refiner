import type { Destination } from '../../shared/types.ts';

export function destinationSummary(d: Destination | undefined): { tone: 'ok' | 'info' | 'warn'; text: string } {
  if (!d) return { tone: 'warn', text: 'No provider selected.' };
  switch (d.scope) {
    case 'none':
      return { tone: 'ok', text: `Offline demo rules: nothing leaves ${d.host.replace(/\s*\(no AI\)$/, '') || 'this RBR server'} and no AI is used.` };
    case 'device':
      return { tone: 'ok', text: `${d.label} on this machine (${d.host}). Your information stays on this device.` };
    case 'network':
      return { tone: 'info', text: `${d.label} at ${d.host}, another machine on your network. RBR asks before sending.` };
    default:
      return { tone: 'warn', text: `${d.label} (${d.host}), a cloud service. RBR asks before sending anything and can redact identifiers first.` };
  }
}
