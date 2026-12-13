import type { Settings } from './settings';
import { parseSettings } from './ui/controls';

/** The reference camera stands 6.2 km toward the −z endcap of the default
 * 24 km habitat. Shorter habitats keep the same fraction of the half-length. */
const REFERENCE_Z = -6.2, REFERENCE_HALF_LENGTH = 12;

/** Validate an imported experiment for `scripts/audit-glass.mjs` and keep only
 * its physical inputs. The audit owns view, layer, quality and display: an
 * exported diagnostic layer would otherwise be measured instead of light, and
 * the cached variant would wait for a surface atlas that only Natural light fills. */
export function glassAuditSetup(input: unknown) {
  const physical = parseSettings(input);
  const settings: Settings = {
    ...physical, diagnostic: 'natural', quality: 'high', view: 'valley', clouds: false, paused: true,
    stopWhenConverged: false, denoise: false, adaptiveExposure: false, exposure: 4
  };
  const half = settings.length / 2;
  const z = half >= REFERENCE_HALF_LENGTH ? REFERENCE_Z : REFERENCE_Z * half / REFERENCE_HALF_LENGTH;
  return { settings, camera: { z, rule: half >= REFERENCE_HALF_LENGTH ? 'reference' : 'scaled to half-length' } };
}
