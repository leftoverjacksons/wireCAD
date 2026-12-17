import type { NodeDefinition, NodeSchema, PortDef, SketchEdge, Value } from '../core/types.js';
import { circleWire, compoundOf, faceWithHoles, wireWithEdges, type Segment } from '../geometry/build.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, shapeOf, tessellate } from '../geometry/kernel.js';
import { entityName } from '../geometry/naming.js';
import { WORLD_XY, pointOnPlane } from '../geometry/plane.js';
import { decodeSketch, dimensionsOf, idsOf, knotsOf, refsOf, sharedEnds } from '../sketch/model.js';
import { placeReferences } from '../sketch/references.js';
import type { Region } from '../sketch/regions.js';
import { chainsOf, nestRegions, outlineOf, regionsOf, signedArea, stepsOf } from '../sketch/regions.js';
import { midpointOf } from '../sketch/arc.js';
import { endHolds, polesOf } from '../sketch/spline.js';
import { solveSketch } from '../sketch/solver.js';
import { asPlane } from './coerce.js';

/** Alternating name and value: the dimensions the sketch was drawn with. */
function storedDimensions(value: Value | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(value)) return out;
  for (let i = 0; i + 1 < value.length; i += 2) {
    const name = value[i];
    const number = value[i + 1];
    if (typeof name === 'string' && typeof number === 'number') out.set(name, number);
  }
  return out;
}

/**
 * A sketch that holds its own rules. The shape is whatever satisfies them, so
 * the node's dimensions are the handles: each one the sketch names becomes a
 * port, editable in place or driven from elsewhere, and the solver decides where
 * the geometry ends up.
 */
export const constrainedSchema: NodeSchema = {
  type: 'sketch.constrained',
  label: 'Sketch',
  category: 'Sketch',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane', default: WORLD_XY },
    // The body the sketch measures from, when it measures from one. Left
    // unwired by a sketch that refers to nothing, which is most of them.
    { id: 'body', label: 'Measures from', type: 'geometry' },
    { id: 'points', label: 'Points', type: 'list', default: [], hidden: true },
    { id: 'entities', label: 'Entities', type: 'list', default: [], hidden: true },
    { id: 'constraints', label: 'Constraints', type: 'list', default: [], hidden: true },
    { id: 'dims', label: 'Dimensions', type: 'list', default: [], hidden: true },
    { id: 'refs', label: 'References', type: 'list', default: [], hidden: true },
    // Each entity's permanent id (`Sketch.ids`); empty while each is its index.
    { id: 'ids', label: 'Entity ids', type: 'list', default: [], hidden: true },
    // Keeps a deleted entity's id from being given out again. Hashed although
    // it builds nothing: it never changes without the entities changing too,
    // and a cached result must not hide one that is invalid.
    { id: 'nextId', label: 'Next id', type: 'number', default: 0, hidden: true },
    // Where each dimension was dragged to. Nothing the kernel builds depends on
    // it, so it is cosmetic and changing it rebuilds nothing.
    {
      id: 'places',
      label: 'Placements',
      type: 'list',
      default: [],
      hidden: true,
      cosmetic: true,
    },
  ],
  outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
  expand(inputs) {
    let names: string[] = [];
    try {
      names = dimensionsOf(
        decodeSketch(
          inputs.points ?? [],
          inputs.entities ?? [],
          inputs.constraints ?? [],
          inputs.refs ?? [],
          inputs.ids ?? [],
          inputs.nextId ?? 0,
        ),
      );
    } catch {
      // A malformed sketch grows no ports; evaluating it reports why.
      return {};
    }

    const stored = storedDimensions(inputs.dims);
    const ports: PortDef[] = names.map((name) => ({
      id: dimensionPort(name),
      label: name,
      type: 'number',
      default: stored.get(name) ?? 0,
    }));

    return { inputs: ports, outputs: ports.map((port) => ({ ...port, echoes: port.id })) };
  },
};

/** Namespaced so a dimension called "plane" cannot collide with the plane port. */
export function dimensionPort(name: string): string {
  return `d_${name}`;
}

export const constrainedSchemas: readonly NodeSchema[] = [constrainedSchema];

export function createConstrainedNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  const sketch: NodeDefinition = {
    ...constrainedSchema,
    names: true,
    evaluate(inputs, { nodeId }) {
      const plane = asPlane(inputs.plane ?? null, 'plane');
      const model = decodeSketch(
        inputs.points ?? [],
        inputs.entities ?? [],
        inputs.constraints ?? [],
        inputs.refs ?? [],
        inputs.ids ?? [],
        inputs.nextId ?? 0,
      );

      // What the sketch measures from is put where the body now has it, before
      // anything is solved: those points are the body's to place, and the rest
      // of the sketch is whatever satisfies its rules around them.
      if (refsOf(model).length > 0) {
        if ((inputs.body ?? null) === null) {
          throw new Error(
            'This sketch measures from a body, and no body is wired into it — ' +
              'wire one into "Measures from", or delete the dimensions that reach for it',
          );
        }
        // A coarse mesh is enough: an edge's ends and a circle's centre do not
        // depend on how finely it was sampled.
        const { mesh } = tessellate(oc, shapeOf(inputs.body ?? null, 'body') as Shape, 1.0, 0.6);
        const missing = placeReferences(model, mesh.edges, plane);
        if (missing.length > 0) {
          throw new Error(
            `${missing.length === 1 ? 'An edge' : `${missing.length} edges`} this sketch measures ` +
              'from can no longer be found on the body — removed, or moved too far to be recognised',
          );
        }
      }

      const dimensions = new Map<string, number>();
      for (const name of dimensionsOf(model)) {
        const value = inputs[dimensionPort(name)];
        if (typeof value !== 'number' || Number.isNaN(value)) {
          throw new Error(`Dimension "${name}" is not a number`);
        }
        dimensions.set(name, value);
      }

      // A held end that holds nothing would leave the spline free there with
      // nothing said, so each one is checked before anything is built.
      for (const rule of model.constraints) {
        if (rule.kind !== 'splineTangent') continue;
        const spline = model.entities[rule.a];
        const other = model.entities[rule.b];
        if (spline?.kind !== 'spline' || (other?.kind !== 'line' && other?.kind !== 'arc')) {
          throw new Error('A spline tangent needs a spline and a line or an arc');
        }
        if (spline.a === spline.b) throw new Error('A closed spline has no end to hold tangent');
        if (!sharedEnds(model, rule.a, rule.b).includes(rule.point)) {
          throw new Error('A spline held tangent to a line or arc no longer shares an end with it');
        }
        if (!(dimensions.get(rule.dimension)! > 0)) {
          throw new Error(
            `Weight "${rule.dimension}" must be more than 0: it is how far the spline holds the direction`,
          );
        }
      }

      const result = solveSketch(model, dimensions);
      if (!result.solved) {
        throw new Error(
          `These constraints cannot all hold at once — off by ${result.worst.toFixed(3)} mm. ` +
            'Check for a dimension fighting a relation.',
        );
      }

      // Whatever the sketch closes around becomes material, and whatever is
      // drawn inside that becomes a hole in it. One sketch can hold as many of
      // both as it likes; nesting decides which is which, not drawing order.
      // What it does not close is a curve, carried alongside the faces for
      // whatever wants one — a surface extruded from it.
      const holds = (entity: number) => endHolds(model, entity, result.points, dimensions);
      const regions = regionsOf(model);
      const chains = chainsOf(model);
      if (regions.length === 0 && chains.length === 0) {
        throw new Error('This sketch has nothing drawn in it yet — draw a loop, a circle, or a line');
      }

      // Each edge built, with the id of the entity it was built from: what a
      // face swept from it will be named after, so it is recorded here, where
      // the link is known, rather than guessed at from geometry later.
      const ids = idsOf(model);
      const sketchEdges: SketchEdge[] = [];
      const record = (built: { wire: Shape; edges: Array<Shape | null> }, segments: Segment[]) => {
        built.edges.forEach((edge, index) => {
          if (edge === null) return;
          const id = ids[segments[index]!.source!]!;
          sketchEdges.push({ edge, name: entityName(nodeId, id), order: id });
        });
        return built.wire;
      };

      // A wire bounds material when it runs anticlockwise and takes it away
      // when it runs clockwise. Which way a loop was drawn says nothing about
      // which it is meant to be, so each one is turned to suit its part.
      const wireOf = (region: Region, hole: boolean): Shape => {
        if (region.kind === 'circle') {
          const centre = result.points[region.centre]!;
          const radius = result.radii[region.entity]!;
          if (radius <= 0) throw new Error('A circle here solved to a radius of zero or less');
          const wire = circleWire(oc, plane, radius, centre.u, centre.v);
          const explorer = new oc.TopExp_Explorer_2(
            wire,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
          );
          const id = ids[region.entity]!;
          sketchEdges.push({ edge: explorer.Current(), name: entityName(nodeId, id), order: id });
          explorer.delete();
          return hole ? oc.TopoDS.Wire_1(wire.Reversed()) : wire;
        }

        // Which way it runs is read off its outline, arcs bulging as drawn: the
        // corners alone could say the opposite of a loop with a large arc in it.
        const outline = outlineOf(region, model.entities, result.points, holds);
        const segments = segmentsOf(region);
        if (signedArea(outline) < 0 !== hole) {
          segments.reverse();
          for (const segment of segments) {
            [segment.from, segment.to] = [segment.to, segment.from];
            segment.poles?.reverse();
          }
        }
        return record(wireWithEdges(oc, segments), segments);
      };

      // A loop or a curve as edges: straight from one point to the next, or
      // for an arc, through its middle — which does not depend on which way
      // round it is walked.
      const segmentsOf = (walk: { entities: number[]; points: number[] }): Segment[] =>
        stepsOf(walk).map((step) => {
          const at = (index: number) => {
            const point = result.points[index]!;
            return pointOnPlane(plane, point.u, point.v);
          };
          const entity = model.entities[step.entity];
          if (entity?.kind === 'spline') {
            const poles = polesOf(
              knotsOf(entity).map((index) => result.points[index]!),
              entity.a === entity.b,
              holds(step.entity),
            ).map((pole) => pointOnPlane(plane, pole.u, pole.v));
            // Walked from its far end, its poles run the other way.
            if (step.from !== entity.a) poles.reverse();
            return { from: at(step.from), to: at(step.to), poles, source: step.entity };
          }
          if (entity?.kind !== 'arc') return { from: at(step.from), to: at(step.to), source: step.entity };
          const middle = midpointOf(
            result.points[entity.centre]!,
            result.points[entity.a]!,
            result.points[entity.b]!,
          );
          return {
            from: at(step.from),
            to: at(step.to),
            through: pointOnPlane(plane, middle.u, middle.v),
            source: step.entity,
          };
        });

      const faces = nestRegions(regions, result.points, result.radii, model.entities).map((face) =>
        faceWithHoles(
          oc,
          wireOf(regions[face.outer]!, false),
          face.holes.map((hole) => wireOf(regions[hole]!, true)),
        ),
      );

      const curves = chains.map((chain) => {
        const segments = segmentsOf(chain);
        return record(wireWithEdges(oc, segments), segments);
      });

      return {
        profile: geometry(compoundOf(oc, [...faces, ...curves]), plane, undefined, { sketchEdges }),
      };
    },
  };

  return [sketch];
}
