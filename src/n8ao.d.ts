declare module 'n8ao' {
  import type { Camera, Color, Scene } from 'three';
  import { Pass } from 'postprocessing';
  /** Solo lo que usa post.ts. */
  export class N8AOPostPass extends Pass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    configuration: {
      aoSamples: number; aoRadius: number; denoiseSamples: number; denoiseRadius: number; distanceFalloff: number; intensity: number;
      halfRes: boolean; gammaCorrection: boolean; transparencyAware: boolean; color: Color;
    };
    autoDetectTransparency: boolean;
  }
}
