export type QualityName = 'low' | 'medium' | 'high';
export interface Quality {
  maxDpr: number; minDpr: number;
  reflections: boolean; shadows: number; streetLights: number; bloom: boolean; physicalPaint: boolean; far: number; smoke: number; skids: number; speedBlur: boolean; rooms: boolean; sky: number; starCount: number; rain: number; rivals: number;
}
export const QUALITY: Record<QualityName, Quality> = {
  low:    { maxDpr: 1,   minDpr: 0.6, reflections: false, shadows: 0,    streetLights: 0, bloom: false, physicalPaint: false, far: 700, smoke: 70, skids: 500, speedBlur: false, rooms: false, sky: 512, starCount: 3500, rain: 900, rivals: 3 },
  medium: { maxDpr: 1.5, minDpr: 0.8, reflections: true,  shadows: 1024, streetLights: 1, bloom: false, physicalPaint: true,  far: 1100, smoke: 170, skids: 1200, speedBlur: false, rooms: true, sky: 1024, starCount: 8000, rain: 2200, rivals: 5 },
  high:   { maxDpr: 2,   minDpr: 1,   reflections: true,  shadows: 2048, streetLights: 2, bloom: true,  physicalPaint: true,  far: 1500, smoke: 320, skids: 2400, speedBlur: true, rooms: true, sky: 1536, starCount: 14000, rain: 4200, rivals: 5 },
};

/** Reasonable first guess; the adaptive resolution controller handles the rest. */
export function detectQuality(): QualityName {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'low';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  if (/swiftshader|llvmpipe|software/i.test(name)) return 'low';
  if (matchMedia('(pointer: coarse)').matches) return (navigator.hardwareConcurrency ?? 4) >= 4 ? 'medium' : 'low';
  return /intel/i.test(name) ? 'medium' : 'high';
}
