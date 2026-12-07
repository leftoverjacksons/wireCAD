import { describe, expect, it } from 'vitest';
import { copyFaceSchema, stitchPort, stitchSchema } from '../nodes/surface.js';
import { Evaluator } from './evaluator.js';
import { Graph } from './graph.js';
import { NodeRegistry } from './registry.js';
import type { NodeDefinition } from './types.js';

const none = () => ({});

function setup() {
  const registry = new NodeRegistry();
  registry.registerAll([
    { ...stitchSchema, evaluate: none },
    { ...copyFaceSchema, evaluate: none },
  ] as NodeDefinition[]);
  return { registry, graph: new Graph(registry) };
}

const surfaces = (graph: Graph, nodeId: string): string[] =>
  graph
    .schemaOf(nodeId)
    .inputs.filter((port) => port.type === 'geometry')
    .map((port) => port.id);

describe('inputs that grow as they are wired', () => {
  it('start with two slots', () => {
    const { graph } = setup();
    const stitch = graph.addNode('surface.stitch').id;
    expect(surfaces(graph, stitch)).toEqual(['surface1', 'surface2']);
  });

  it('always keep a free slot after the last one wired', () => {
    const { graph } = setup();
    const stitch = graph.addNode('surface.stitch').id;
    for (let index = 1; index <= 4; index++) {
      const face = graph.addNode('surface.copyface').id;
      graph.connect({ node: face, port: 'surface' }, { node: stitch, port: stitchPort(index) });
    }
    expect(surfaces(graph, stitch)).toEqual(['surface1', 'surface2', 'surface3', 'surface4', 'surface5']);
  });

  it('trim the spare slots when the last is unwired, but keep a gap left in the middle', () => {
    const { graph } = setup();
    const stitch = graph.addNode('surface.stitch').id;
    const wires = [1, 2, 3].map((index) => {
      const face = graph.addNode('surface.copyface').id;
      return graph.connect({ node: face, port: 'surface' }, { node: stitch, port: stitchPort(index) });
    });
    graph.disconnect(wires[1]!.id);
    expect(surfaces(graph, stitch)).toHaveLength(4);
    graph.disconnect(wires[2]!.id);
    expect(surfaces(graph, stitch)).toEqual(['surface1', 'surface2']);
  });

  it('come back as they were from a saved document', () => {
    const { graph, registry } = setup();
    const stitch = graph.addNode('surface.stitch').id;
    for (let index = 1; index <= 3; index++) {
      const face = graph.addNode('surface.copyface').id;
      graph.connect({ node: face, port: 'surface' }, { node: stitch, port: stitchPort(index) });
    }
    const again = Graph.fromJSON(registry, JSON.parse(JSON.stringify(graph.toJSON())));
    expect(surfaces(again, stitch)).toEqual(surfaces(graph, stitch));
    expect(again.incomingEdges(stitch)).toHaveLength(3);
  });

  it('rebuild nothing by growing: the slot count is not part of what is made', () => {
    const { graph, registry } = setup();
    const stitch = graph.addNode('surface.stitch').id;
    const evaluator = new Evaluator(registry);
    evaluator.evaluate(graph);
    graph.setInput(stitch, 'count', 6);
    expect(evaluator.evaluate(graph).stats.evaluated).toBe(0);
  });
});
