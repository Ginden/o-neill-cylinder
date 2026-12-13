import * as THREE from 'three';
import type { Settings } from '../settings';
import { particleOptics,PHASE_TABLE_SIZE,SPECTRAL_BINS } from './mie';
import { cacheOptics } from './cache';
import type { CacheOptics } from './cache';
import { particleKey } from './particles';
import type { Populations } from './particles';

/** Placeholder textures permit shader compilation before worker tables arrive.
 * Standalone renderers can still generate the same tables synchronously. */
export class ParticleTextures {
  readonly textures=[0,1].map(()=>new THREE.DataTexture(new Float32Array(4),1,1,THREE.RGBAFormat,THREE.FloatType));
  key='';
  private installed='';
  aerosolScale=1;
  aerosolExtinction=1;
  blueRatio=1;
  cloudAsymmetry=0.86;
  optics!:CacheOptics;
  get ready() {return this.key===this.installed;}
  apply(settings:Settings,prepared?:Populations|null) {
    this.key=particleKey(settings);
    // null is an outstanding worker request; undefined selects serial tables.
    if (this.ready || prepared===null) return;
    const populations:Populations=prepared??[particleOptics(settings.aerosolRadius,0.35,[1.5,0.01]),
      settings.clouds ? particleOptics(settings.cloudRadius,0.35,[1.333,1e-9]) : null];
    populations.forEach((population,i)=>{
      // Clear air keeps the bound droplet texture (a placeholder or an earlier
      // table): the shader samples it only where clouds are drawn.
      if (!population) return;
      this.textures[i].dispose();
      const texture=new THREE.DataTexture(population.data,PHASE_TABLE_SIZE,SPECTRAL_BINS,THREE.RGBAFormat,THREE.FloatType);
      texture.needsUpdate=true;this.textures[i]=texture;
    });
    this.aerosolScale=1/populations[0].greenExtinction;
    this.aerosolExtinction=populations[0].maximumExtinction/populations[0].greenExtinction;
    this.blueRatio=populations[0].data[6*PHASE_TABLE_SIZE*4+2]/populations[0].greenExtinction;
    if (populations[1]) this.cloudAsymmetry=populations[1].greenAsymmetry;
    this.optics=cacheOptics(populations);this.installed=this.key;
  }
  dispose() {for(const texture of this.textures)texture.dispose();}
}
