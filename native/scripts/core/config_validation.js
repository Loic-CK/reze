import {
  array,
  boolean,
  integer,
  nonNegativeInteger,
  nonNegativeNumber,
  number,
  object,
  positiveNumber,
  probability,
  record,
  rootConfigSchema,
  string,
} from "./config_schemas.js";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(clone);
  const copy = {};
  for (const key of Object.keys(value)) {
    if (!FORBIDDEN_KEYS.has(key)) copy[key] = clone(value[key]);
  }
  return copy;
}

function expectedType(rule) {
  if (rule.type === "number" && rule.integer) return "integer";
  return rule.type;
}

function describe(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function validateScalar(value, rule) {
  if (rule.type === "boolean") {
    return typeof value === "boolean" ? null : "expected boolean";
  }
  if (rule.type === "string") {
    if (typeof value !== "string") return "expected string";
    if (rule.nonEmpty && value.length === 0) return "must not be empty";
    if (rule.pattern && !rule.pattern.test(value)) {
      return `must match ${rule.pattern}`;
    }
    if (rule.oneOf && !rule.oneOf.includes(value)) {
      return `must be one of ${rule.oneOf.join(", ")}`;
    }
    return null;
  }
  if (rule.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return "expected finite number";
    }
    if (rule.integer && !Number.isInteger(value)) return "expected integer";
    if (rule.min !== undefined && value < rule.min) return `must be >= ${rule.min}`;
    if (rule.minExclusive !== undefined && value <= rule.minExclusive) {
      return `must be > ${rule.minExclusive}`;
    }
    if (rule.max !== undefined && value > rule.max) return `must be <= ${rule.max}`;
    if (rule.oneOf && !rule.oneOf.includes(value)) {
      return `must be one of ${rule.oneOf.join(", ")}`;
    }
    return null;
  }
  return null;
}

function originFor(path, origins) {
  let current = path;
  while (current) {
    const exact = origins instanceof Map ? origins.get(current) : origins?.[current];
    if (exact) return exact;
    const dot = current.lastIndexOf(".");
    if (dot < 0) break;
    current = current.slice(0, dot);
  }
  return undefined;
}

const customSchemas = new Map();

export function getSchemaRuleBuilders() {
  return {
    number,
    integer,
    boolean,
    string,
    object,
    record,
    array,
    positiveNumber,
    nonNegativeNumber,
    nonNegativeInteger,
    probability,
  };
}

export function registerConfigSchema(namespace, rule) {
  const ns = String(namespace || "").trim();
  if (!ns || FORBIDDEN_KEYS.has(ns)) {
    throw new TypeError("Config schema namespace must be a safe non-empty string");
  }
  if (!isPlainObject(rule)) {
    throw new TypeError(`Config schema for '${ns}' must be an object`);
  }
  const normalizedRule = rule.type ? rule : object(rule);
  customSchemas.set(ns, normalizedRule);
  return () => {
    if (customSchemas.get(ns) === normalizedRule) {
      customSchemas.delete(ns);
    }
  };
}

export function unregisterConfigSchema(namespace) {
  const ns = String(namespace || "").trim();
  return ns ? customSchemas.delete(ns) : false;
}

export function clearCustomConfigSchemas() {
  customSchemas.clear();
}

function serializeRule(rule) {
  if (rule === null || typeof rule !== "object") return rule;
  if (rule instanceof RegExp) return rule.source;
  if (Array.isArray(rule)) return rule.map(serializeRule);
  const out = {};
  for (const key of Object.keys(rule)) {
    out[key] = serializeRule(rule[key]);
  }
  return out;
}

export function getConfigSchemaDefinition() {
  return serializeRule(rootConfigSchema);
}

export function validateEffectiveConfig(config, origins = new Map()) {
  const effective = clone(config);
  const diagnostics = [];

  function issue(path, rule, value, reason) {
    diagnostics.push({
      path,
      file: originFor(path, origins),
      code: "invalid-effective-config",
      message: `${path}: ${reason} (got ${describe(value)}); ignored and consumer fallback applies`,
      expected: expectedType(rule),
    });
  }

  function validate(value, rule, path) {
    if (rule.type === "object") {
      if (!isPlainObject(value)) {
        issue(path, rule, value, "expected object");
        return undefined;
      }
      const output = {};
      for (const key of Object.keys(value)) {
        if (!FORBIDDEN_KEYS.has(key)) output[key] = clone(value[key]);
      }
      let requiredBroken = false;
      for (const [key, childRule] of Object.entries(rule.properties || {})) {
        const childPath = path ? `${path}.${key}` : key;
        if (!(key in value)) {
          if (childRule.required) {
            requiredBroken = true;
            diagnostics.push({
              path: childPath,
              file: originFor(path, origins),
              code: "invalid-effective-config",
              message: `${childPath}: required setting is missing`,
              expected: expectedType(childRule),
            });
          }
          continue;
        }
        const childValue = validate(value[key], childRule, childPath);
        if (childValue === undefined) {
          delete output[key];
          if (childRule.required) requiredBroken = true;
        } else {
          output[key] = childValue;
        }
      }
      if (rule.values) {
        for (const [key, child] of Object.entries(value)) {
          if (rule.properties?.[key]) continue;
          const childPath = path ? `${path}.${key}` : key;
          const childValue = validate(child, rule.values, childPath);
          if (childValue === undefined) delete output[key];
          else output[key] = childValue;
        }
      }
      // Non-root objects with a missing or invalid required property are dropped
      // wholesale (e.g. malformed array entries/sub-objects) instead of staying
      // in the effective config with required keys absent.
      if (requiredBroken && path !== "") return undefined;
      return output;
    }

    if (rule.type === "array") {
      if (!Array.isArray(value)) {
        issue(path, rule, value, "expected array");
        return undefined;
      }
      if (rule.length !== undefined && value.length !== rule.length) {
        issue(path, rule, value, `expected exactly ${rule.length} entries`);
        return undefined;
      }
      if (!rule.items) return clone(value);
      const output = [];
      for (let index = 0; index < value.length; index++) {
        const itemPath = `${path}.${index}`;
        const item = validate(value[index], rule.items, itemPath);
        if (item !== undefined) output.push(item);
        else {
          diagnostics.push({
            path: itemPath,
            file: originFor(path, origins),
            code: "invalid-effective-config-entry",
            message: `${itemPath}: invalid array entry ignored`,
          });
        }
      }
      return output;
    }

    const error = validateScalar(value, rule);
    if (error) {
      issue(path, rule, value, error);
      return undefined;
    }
    return value;
  }

  const sanitized = validate(effective, rootConfigSchema, "");
  const resultConfig = sanitized || {};

  for (const [namespace, rule] of customSchemas.entries()) {
    if (isPlainObject(resultConfig.custom) && namespace in resultConfig.custom) {
      const validated = validate(
        resultConfig.custom[namespace],
        rule,
        `custom.${namespace}`
      );
      if (validated === undefined) delete resultConfig.custom[namespace];
      else resultConfig.custom[namespace] = validated;
    } else if (namespace in resultConfig) {
      const validated = validate(resultConfig[namespace], rule, namespace);
      if (validated === undefined) delete resultConfig[namespace];
      else resultConfig[namespace] = validated;
    }
  }

  return { config: resultConfig, diagnostics };
}
