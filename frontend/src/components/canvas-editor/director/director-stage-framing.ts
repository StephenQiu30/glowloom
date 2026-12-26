import {
  Box3,
  Euler,
  Frustum,
  Matrix4,
  PerspectiveCamera,
  Vector3,
} from "three";
import type {
  Director,
  DirectorCamera,
  DirectorObject,
} from "./director-model";
import { DIRECTOR_MODELS } from "./director-model-catalog";
import { directorAspectRatio } from "./director-view-layout";

// Use the entire motion envelope, not just the object's rest position.
function occupiedBounds(objects: DirectorObject[]) {
  const bounds = new Box3();
  const matrix = new Matrix4();
  const scale = new Vector3();
  const euler = new Euler();
  const world = new Box3();
  for (const object of objects) {
    const model = DIRECTOR_MODELS.find((m) => m.id === object.builtin_model);
    const width = (model?.widthM ?? 1) / 2;
    const depth = (model?.depthM ?? 1) / 2;
    const local = new Box3(
      new Vector3(-width, 0, -depth),
      new Vector3(width, model?.heightM ?? 2, depth),
    );
    for (const { position, rotation, scale: factors } of [
      object.transform,
      ...object.keyframes.map((k) => k.transform),
    ]) {
      matrix.makeRotationFromEuler(
        euler.set(rotation[0], rotation[1], rotation[2]),
      );
      matrix.scale(scale.fromArray(factors));
      matrix.setPosition(position[0], position[1], position[2]);
      bounds.union(world.copy(local).applyMatrix4(matrix));
    }
  }
  return bounds;
}

// For each keyframe find the shortest translation along X which puts the
// entire box outside a side plane. Frustum normals point into the view.
function clearance(
  camera: DirectorCamera,
  box: Box3,
  aspect: number,
  side: number,
) {
  const lens = new PerspectiveCamera(
    camera.fov,
    aspect,
    camera.near,
    camera.far,
  );
  const frustum = new Frustum();
  const projection = new Matrix4();
  const corner = new Vector3();
  const target = new Vector3();
  let required = 0;
  for (const frame of [camera, ...camera.keyframes]) {
    lens.position.fromArray(frame.transform.position);
    lens.lookAt(target.fromArray(frame.target ?? camera.target));
    lens.rotateZ(frame.roll ?? camera.roll ?? 0);
    lens.fov = frame.fov ?? camera.fov;
    lens.updateProjectionMatrix();
    lens.updateMatrixWorld();
    frustum.setFromProjectionMatrix(
      projection.multiplyMatrices(
        lens.projectionMatrix,
        lens.matrixWorldInverse,
      ),
    );
    let step = Infinity;
    for (const plane of frustum.planes) {
      const n = plane.normal;
      const rate = n.x * side;
      if (
        rate <= 0 ||
        Math.abs(plane.distanceToPoint(lens.position)) >= camera.near / 2
      )
        continue;
      corner.set(
        n.x > 0 ? box.max.x : box.min.x,
        n.y > 0 ? box.max.y : box.min.y,
        n.z > 0 ? box.max.z : box.min.z,
      );
      step = Math.min(
        step,
        (plane.distanceToPoint(corner) + camera.near) / rate,
      );
    }
    required = Math.max(required, step);
  }
  return required;
}

export function separateDirectorStage(
  scene: Director,
  objects: DirectorObject[],
  camera: DirectorCamera,
  bounds: Box3,
) {
  if (!scene.objects.length) return true;
  const prior = occupiedBounds(scene.objects);
  const active = scene.shots.find((s) => s.id === scene.active_shot_id);
  const previous = scene.cameras.find((c) => c.id === active?.camera_id);
  const aspect = directorAspectRatio(scene.aspect_ratio);
  const shift = (side: number) =>
    Math.max(
      side > 0 ? prior.max.x - bounds.min.x : bounds.max.x - prior.min.x,
      clearance(camera, prior, aspect, side),
      previous ? clearance(previous, bounds, aspect, -side) : 0,
    );
  const right = shift(1),
    left = shift(-1);
  const offset = right <= left ? right : -left;
  if (
    !Number.isFinite(offset) ||
    Math.max(Math.abs(bounds.min.x + offset), Math.abs(bounds.max.x + offset)) >
      10000
  )
    return false;
  for (const o of [...objects, camera]) {
    o.transform.position[0] += offset;
    for (const k of o.keyframes) k.transform.position[0] += offset;
  }
  camera.target[0] += offset;
  for (const k of camera.keyframes) if (k.target) k.target[0] += offset;
  return true;
}
