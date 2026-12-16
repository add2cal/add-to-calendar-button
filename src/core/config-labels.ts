import { compile_label, compile_label_pack } from './label';
import { parse_object_attribute } from './text';
import type { Label, LabelPack } from './label';

type ConfigLabels = { explicit: Label | undefined; custom: LabelPack };
const configLabels = new WeakMap<object, ConfigLabels>();

function ingest_config_labels(config: { label?: unknown; customLabels?: unknown }): ConfigLabels {
  let custom = config.customLabels;
  if (typeof custom === 'string') {
    try {
      custom = parse_object_attribute(custom);
    } catch {
      custom = undefined;
    }
  }
  const labels = { explicit: compile_label(config.label), custom: compile_label_pack(custom) };
  configLabels.set(config, labels);
  return labels;
}

function config_labels(config: object): ConfigLabels | undefined {
  return configLabels.get(config);
}

export { config_labels, ingest_config_labels };
