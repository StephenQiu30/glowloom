import * as THREE from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { disposeDirectorObject } from "@/components/canvas/director/director-scene";
type ResourceEntry = {
  controller: AbortController;
  pending: Promise<THREE.Object3D>;
  template?: THREE.Object3D;
  consumers: number;
};

/** A viewport-owned cache. Every display owns its geometry, material, texture and skeleton. */
export class DirectorResources {
  private controller = new AbortController();
  private entries = new Map<string, ResourceEntry>();

  async load(
    key: string,
    loader: (signal: AbortSignal) => Promise<THREE.Object3D>,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.controller.signal.throwIfAborted();
    const entry = this.entries.get(key) ?? this.read(key, loader);
    entry.consumers++;
    const lifetime = AbortSignal.any([signal, entry.controller.signal]);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.consumers--;
      if (!entry.consumers && !entry.template) this.drop(key, entry);
      this.trim();
    };
    let cancel!: () => void;
    const cancellation = new Promise<never>((_, reject) => {
      cancel = () => {
        release();
        reject(lifetime.reason);
      };
      lifetime.addEventListener("abort", cancel, { once: true });
    });
    try {
      const template = await Promise.race([entry.pending, cancellation]);
      lifetime.throwIfAborted();
      return this.copy(template);
    } finally {
      lifetime.removeEventListener("abort", cancel);
      release();
    }
  }

  private read(
    key: string,
    loader: (signal: AbortSignal) => Promise<THREE.Object3D>,
  ) {
    const controller = new AbortController();
    const pending = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted();
      const template = await loader(controller.signal);
      if (controller.signal.aborted) {
        disposeDirectorObject(template);
        controller.signal.throwIfAborted();
      }
      entry.template = template;
      return template;
    });
    const entry: ResourceEntry = { controller, pending, consumers: 0 };
    this.entries.set(key, entry);
    return entry;
  }

  private copy(template: THREE.Object3D) {
    const model = clone(template);
    const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>(),
      materials = new Map<THREE.Material, THREE.Material>(),
      textures = new Map<THREE.Texture, THREE.Texture>();
    const material = (source: THREE.Material) => {
      let value = materials.get(source);
      if (!value) {
        value = source.clone();
        materials.set(source, value);
        const fields = value as unknown as Record<string, unknown>;
        for (const [name, property] of Object.entries(fields))
          if (property instanceof THREE.Texture) {
            if (!textures.has(property))
              textures.set(property, property.clone());
            fields[name] = textures.get(property);
          }
      }
      return value;
    };
    model.traverse((object) => {
      if (
        !(object instanceof THREE.Mesh) &&
        !(object instanceof THREE.Line) &&
        !(object instanceof THREE.Points)
      )
        return;
      if (!geometries.has(object.geometry))
        geometries.set(object.geometry, object.geometry.clone());
      object.geometry = geometries.get(object.geometry)!;
      object.material = Array.isArray(object.material)
        ? object.material.map(material)
        : material(object.material);
    });
    model.animations = template.animations;
    return model;
  }

  private drop(key: string, entry: ResourceEntry) {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    entry.controller.abort();
    if (entry.template) disposeDirectorObject(entry.template);
  }

  private trim() {
    if (this.entries.size <= 32) return;
    for (const [key, entry] of this.entries) {
      if (entry.template && !entry.consumers) this.drop(key, entry);
      if (this.entries.size <= 32) break;
    }
  }

  dispose() {
    this.controller.abort();
    for (const [key, entry] of this.entries) this.drop(key, entry);
  }
}
