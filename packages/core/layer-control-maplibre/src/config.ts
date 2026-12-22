import { loadSprites } from "@xtramaps/legend-symbols-maplibre";
import type {
  HydratedEntry,
  LayerControlConfig,
  LayerControlEntry,
  StyleWithSpriteLoaded,
} from "./types";

/**
 * Loose recursive tree-node shape shared by the config-parsing helpers below - entries
 * are either plain layer-id strings or objects that may recurse via `entries`,
 * `subLayers` or `layers` (the latter two don't occur in the current data model and are
 * supported defensively).
 */
type EntryLike =
  | string
  | (Record<string, unknown> & { id?: string; type?: string });

export const getLabel = (entry: EntryLike): string =>
  typeof entry === "string"
    ? entry
    : (entry.label as string) || (entry.id as string);

export const getId = (entry: EntryLike): string =>
  typeof entry === "string" ? entry : (entry.id as string);

export const asLayer = (entry: EntryLike): Record<string, unknown> =>
  typeof entry === "string"
    ? { id: entry, isLayer: true, type: "layer" }
    : { ...entry, isLayer: true, type: "layer" };

export const getRadioGroups = (
  groups: EntryLike[],
  selected?: boolean,
): Record<string, string | string[] | null> => {
  const radioGroups: Record<string, string | string[] | null> = {};

  groups
    .filter(
      (g): g is Record<string, unknown> =>
        typeof g !== "string" && g.isBasemap === true,
    )
    .forEach((g) => {
      const entries = g.entries as EntryLike[] | undefined;
      const id = g.id as string;
      if (selected) {
        radioGroups[id] =
          entries && entries.length > 0 ? getId(entries[0]) : null;
      } else {
        radioGroups[id] = entries ? entries.map((e) => getId(e)) : [];
      }
    });

  return radioGroups;
};

const getRadioGroupLayers = (
  groups: EntryLike[],
  selectedOnly?: boolean,
  hidden: Set<string> = new Set(),
): Record<string, string | string[] | null> => {
  const radioGroups: Record<string, string | string[] | null> = {};

  groups
    .filter(
      (g): g is Record<string, unknown> =>
        typeof g !== "string" && g.type === "radio-group",
    )
    .forEach((g) => {
      const entries = g.entries as EntryLike[] | undefined;
      const id = g.id as string;
      if (selectedOnly) {
        // first entry that is not hidden in the style, falling back to the first entry
        const selected =
          entries?.find((e) => !hidden.has(getId(e))) ?? entries?.[0];
        radioGroups[id] = selected ? getId(selected) : null;
      } else {
        radioGroups[id] = entries ? entries.map((e) => getId(e)) : [];
      }
    });

  return radioGroups;
};

export const getIds = (entries: EntryLike[], types?: string[]): string[] => {
  const ids: string[] = [];

  entries.forEach((e) => {
    const type = typeof e === "string" ? undefined : e.type;
    if (!types || types.includes(type as string)) {
      ids.push(getId(e));
    }
    const children =
      typeof e === "string"
        ? undefined
        : (e.entries as EntryLike[] | undefined);
    if (children) {
      getIds(children, types).forEach((id) => {
        ids.push(id);
      });
    }
  });

  return ids;
};

/** Every entry (string or object) reduces to a plain id string - preserved from `g.id || g`. */
const idOf = (g: EntryLike): string =>
  typeof g === "string" ? g : (g.id as string);

const childrenOf = (g: EntryLike): EntryLike[] =>
  typeof g === "string"
    ? []
    : ((g.entries || g.subLayers || g.layers || []) as EntryLike[]);

export const getDeps = (
  groups: EntryLike[],
  parents: string[] = [],
): Record<string, string[]> => {
  const deps: Record<string, string[]> = {};

  groups.forEach((g) => {
    const id = idOf(g);
    const childDeps = getDeps(childrenOf(g), parents.concat([id]));
    deps[id] = [
      ...new Set(parents.concat([id]).concat(Object.values(childDeps).flat())),
    ];
    Object.keys(childDeps).forEach((c) => {
      deps[c] = childDeps[c];
    });
  });

  return deps;
};

export const getParentDeps = (
  groups: EntryLike[],
  parents: string[] = [],
): Record<string, string[]> => {
  const deps: Record<string, string[]> = {};

  groups.forEach((g) => {
    const id = idOf(g);
    const childDeps = getParentDeps(childrenOf(g), [id].concat(parents));
    deps[id] = parents.filter((id2) => id2 !== id);
    Object.keys(childDeps).forEach((c) => {
      deps[c] = childDeps[c];
    });
  });

  return deps;
};

export function getChildDeps(groups: EntryLike[]): Record<string, string[]>;
export function getChildDeps(
  groups: EntryLike[],
  tmp: true,
): { clean: Record<string, string[]>; tmp: Record<string, string[]> };
export function getChildDeps(
  groups: EntryLike[],
  tmp?: boolean,
):
  | Record<string, string[]>
  | { clean: Record<string, string[]>; tmp: Record<string, string[]> } {
  const deps: {
    clean: Record<string, string[]>;
    tmp: Record<string, string[]>;
  } = {
    clean: {},
    tmp: {},
  };

  groups.forEach((g) => {
    const id = idOf(g);
    const childDeps = getChildDeps(childrenOf(g), true);
    deps.tmp[id] =
      Object.keys(childDeps.tmp).length > 0
        ? [...new Set([id].concat(Object.values(childDeps.tmp).flat()))]
        : [id];
    deps.clean[id] = deps.tmp[id].filter((id2) => id2 !== id);
    Object.keys(childDeps.clean).forEach((c) => {
      deps.clean[c] = childDeps.clean[c];
    });
  });

  return tmp ? deps : deps.clean;
}

/** Ids of all style layers with `layout.visibility: "none"`. */
const getHiddenLayerIds = (style: StyleWithSpriteLoaded | null): Set<string> =>
  new Set(
    (style?.layers ?? [])
      .filter(
        (layer) =>
          (layer as { layout?: { visibility?: string } }).layout?.visibility ===
          "none",
      )
      .map((layer) => layer.id),
  );

/**
 * Layers are selected unless hidden in the style. A merge-group is shown as a single entry,
 * so it is selected as soon as one of its layers is visible; groups (whose entries are
 * listed individually) are selected only if all of their entries are selected.
 */
const getSelectedIds = (
  entries: EntryLike[],
  hidden: Set<string>,
): string[] => {
  const selected: string[] = [];

  const visit = (entry: EntryLike): boolean => {
    if (typeof entry === "string") {
      return true;
    }
    const id = entry.id as string;
    if (entry.type === "layer") {
      const isSelected = !hidden.has(id);
      if (isSelected) selected.push(id);
      return isSelected;
    }
    const states = ((entry.entries as EntryLike[] | undefined) ?? []).map(
      visit,
    );
    const isSelected =
      entry.type === "merge-group" && states.length > 0
        ? states.some(Boolean)
        : states.every(Boolean);
    if (isSelected) selected.push(id);
    return isSelected;
  };

  entries.forEach(visit);

  return selected;
};

/** Ids of all groups and radio-groups, except those configured with `opened: false`. */
const getOpenedIds = (entries: EntryLike[]): string[] => {
  const ids: string[] = [];

  entries.forEach((e) => {
    if (typeof e === "string") {
      return;
    }
    if (
      (e.type === "group" || e.type === "radio-group") &&
      e.opened !== false
    ) {
      ids.push(e.id as string);
    }
    if (e.entries) {
      ids.push(...getOpenedIds(e.entries as EntryLike[]));
    }
  });

  return ids;
};

const getMergeGroupLayerIds = (entries: EntryLike[]): string[] =>
  entries.flatMap((e) => {
    if (typeof e === "string" || !e.entries) {
      return [];
    }
    const children = e.entries as EntryLike[];
    return e.type === "merge-group"
      ? children.map(getId)
      : getMergeGroupLayerIds(children);
  });

const getLayers = (
  style: StyleWithSpriteLoaded | null,
): Record<string, Record<string, unknown>> =>
  style?.layers
    ? style.layers.reduce(
        (layers: Record<string, Record<string, unknown>>, layer, index) => {
          layers[layer.id] = {
            id: layer.id,
            isLayer: true,
            type: "layer",
            sourceLayer: (layer as { "source-layer"?: string })["source-layer"],
            index,
          };
          return layers;
        },
        {},
      )
    : {};

const getLayersFor = (
  sourceLayer: string,
  layers: Record<string, Record<string, unknown>>,
): Record<string, unknown>[] =>
  Object.values(layers)
    .filter((layer) => layer.sourceLayer === sourceLayer)
    .slice()
    .sort((layer) => layer.index as number);

const enrichLayer = (
  target: Record<string, unknown>,
  layers: Record<string, Record<string, unknown>>,
): Record<string, unknown> =>
  Object.hasOwn(layers, target.id as string)
    ? { ...target, ...layers[target.id as string] }
    : target;

const mergeLayers = (
  from: Record<string, unknown>[],
  into: Record<string, unknown>[],
): Record<string, unknown>[] => {
  return from.map((layer) => {
    const matching = into.find((layer2) => layer2.id === layer.id);
    if (matching) {
      return { ...matching, ...layer };
    }
    return layer;
  });
};

const entryTypes = ["merge-group", "radio-group", "group", "layer", undefined];

const validate = (entry: EntryLike): boolean => {
  if (typeof entry !== "string" && !Object.hasOwn(entry, "id")) {
    // eslint-disable-next-line no-console
    console.error(
      "Invalid entry, only strings or objects with id allowed.",
      entry,
    );
    return false;
  }
  if (
    !entryTypes.includes(typeof entry === "string" ? undefined : entry.type)
  ) {
    // eslint-disable-next-line no-console
    console.error(
      "Invalid entry, unknown type:",
      typeof entry === "string" ? undefined : entry.type,
    );
    return false;
  }
  return true;
};

const hydrate = (
  entries: EntryLike[],
  layers: Record<string, Record<string, unknown>>,
): Record<string, unknown>[] => {
  return entries
    .map((source) => {
      if (!validate(source)) {
        return null;
      }
      const entry =
        typeof source !== "string" &&
        source.type === "merge-group" &&
        source.symbol
          ? {
              ...source,
              symbol: hydrate(source.symbol as EntryLike[], layers),
            }
          : source;
      if (
        typeof entry !== "string" &&
        entry.type === "merge-group" &&
        entry.sourceLayer
      ) {
        const matching = getLayersFor(entry.sourceLayer as string, layers);
        return {
          ...entry,
          entries: entry.entries
            ? mergeLayers(
                matching,
                hydrate(entry.entries as EntryLike[], layers),
              )
            : matching,
        };
      }
      if (typeof entry !== "string" && entry.entries) {
        return {
          ...entry,
          entries: hydrate(entry.entries as EntryLike[], layers),
        };
      }
      if (typeof entry !== "string" && (entry.layers || entry.subLayers)) {
        return entry;
      }
      return enrichLayer(asLayer(entry), layers);
    })
    .filter((entry): entry is Record<string, unknown> => entry !== null);
};

export const parse = async (
  style: StyleWithSpriteLoaded,
  entriesCfg: LayerControlEntry[],
  preferStyle?: boolean,
): Promise<LayerControlConfig> => {
  const styleMetadataCfg =
    preferStyle &&
    style.metadata &&
    (style.metadata as Record<string, unknown>)["ldproxy:layerControl"]
      ? ((style.metadata as Record<string, unknown>)[
          "ldproxy:layerControl"
        ] as {
          opened?: boolean;
          onlyLegend?: boolean;
          entries?: LayerControlEntry[];
        })
      : ({} as {
          opened?: boolean;
          onlyLegend?: boolean;
          entries?: LayerControlEntry[];
        });

  const { opened, onlyLegend, entries = entriesCfg } = styleMetadataCfg;
  const layers = getLayers(style);
  const hidden = getHiddenLayerIds(style);
  const hydrated = hydrate(entries as EntryLike[], layers);

  const config: LayerControlConfig = {
    opened,
    onlyLegend,
    entries: hydrated as unknown as HydratedEntry[],
    allIds: getIds(hydrated as EntryLike[]),
    layerIds: getIds(hydrated as EntryLike[], ["layer"]),
    groupIds: getIds(hydrated as EntryLike[], ["group", "radio-group"]),
    selectedIds: getSelectedIds(hydrated as EntryLike[], hidden),
    openedIds: getOpenedIds(hydrated as EntryLike[]),
    mergeGroupLayerIds: getMergeGroupLayerIds(hydrated as EntryLike[]),
    radioIds: getRadioGroupLayers(
      hydrated as EntryLike[],
      true,
      hidden,
    ) as Record<string, string | null>,
    radioGroups: getRadioGroupLayers(hydrated as EntryLike[]) as Record<
      string,
      string[]
    >,
    deps: getDeps(hydrated as EntryLike[]),
    depsParent: getParentDeps(hydrated as EntryLike[]),
    depsChild: getChildDeps(hydrated as EntryLike[]),
    style,
  };

  const sprite = await loadSprites(style);
  if (sprite) {
    style.spriteLoaded = sprite;
  }

  return config;
};

export const initialCfg: LayerControlConfig = {
  entries: [],
  allIds: [],
  layerIds: [],
  groupIds: [],
  selectedIds: [],
  openedIds: [],
  mergeGroupLayerIds: [],
  radioIds: {},
  radioGroups: {},
  deps: {},
  depsParent: {},
  depsChild: {},
  style: null,
};
