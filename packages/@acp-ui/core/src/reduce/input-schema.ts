import type { AcpInputResponse } from "./types";

export interface AcpInputField {
  name: string;
  title: string;
  description?: string;
  type: "string" | "number" | "integer" | "boolean" | "array";
  required: boolean;
  options?: Array<{ value: string; label: string }>;
  defaultValue?: unknown;
  secret?: boolean;
  format?: string;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
}

export interface AcpInputValidationLabels {
  unsupportedForm: string;
  required: string;
  text: string;
  choice: string;
  minLength: (count: number) => string;
  maxLength: (count: number) => string;
  integer: string;
  number: string;
  minimum: (count: number) => string;
  maximum: (count: number) => string;
  boolean: string;
  multiChoice: string;
  unique: string;
  minItems: (count: number) => string;
  maxItems: (count: number) => string;
}
const defaultValidationLabels: AcpInputValidationLabels = {
  unsupportedForm: "This form is not supported by this client.",
  required: "An answer is required.",
  text: "Enter text.",
  choice: "Choose one of the available options.",
  minLength: (count) => `Enter at least ${count} characters.`,
  maxLength: (count) => `Enter at most ${count} characters.`,
  integer: "Enter a whole number.",
  number: "Enter a number.",
  minimum: (count) => `Enter ${count} or greater.`,
  maximum: (count) => `Enter ${count} or less.`,
  boolean: "Choose yes or no.",
  multiChoice: "Choose from the available options.",
  unique: "Each option can only be selected once.",
  minItems: (count) => `Choose at least ${count} options.`,
  maxItems: (count) => `Choose at most ${count} options.`,
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function optionsOf(value: Record<string, unknown>): AcpInputField["options"] {
  const alternatives = Array.isArray(value.oneOf)
    ? value.oneOf
    : Array.isArray(value.anyOf)
      ? value.anyOf
      : undefined;
  if (alternatives) {
    return alternatives.flatMap((option) => {
      const item = record(option);
      return typeof item?.const === "string"
        ? [{ value: item.const, label: typeof item.title === "string" ? item.title : item.const }]
        : [];
    });
  }
  if (!Array.isArray(value.enum)) return undefined;
  return value.enum.flatMap((option, index) =>
    typeof option === "string"
      ? [
          {
            value: option,
            label:
              Array.isArray(value.enumNames) && typeof value.enumNames[index] === "string"
                ? value.enumNames[index]
                : option,
          },
        ]
      : [],
  );
}

/** Only ACP's flat primitive form schema is renderable. Unknown schemas stay read-only. */
export function parseAcpInputFields(schema: Record<string, unknown>): AcpInputField[] | null {
  const properties = record(schema.properties);
  if ((schema.type !== undefined && schema.type !== "object") || !properties) return null;
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields: AcpInputField[] = [];
  for (const [name, raw] of Object.entries(properties)) {
    const value = record(raw);
    if (!value || !["string", "number", "integer", "boolean", "array"].includes(String(value.type)))
      return null;
    const type = value.type as AcpInputField["type"];
    const options = optionsOf(type === "array" ? (record(value.items) ?? {}) : value);
    if (type === "array" && !options?.length && record(value.items)?.type !== "string") return null;
    const metadata = record(value._meta);
    const secret =
      value.isSecret === true ||
      value.format === "password" ||
      metadata?.isSecret === true ||
      Object.values(metadata ?? {}).some((item) => record(item)?.isSecret === true);
    fields.push({
      name,
      title: typeof value.title === "string" ? value.title : name,
      type,
      required: required.includes(name),
      ...(typeof value.description === "string" ? { description: value.description } : {}),
      ...(options ? { options } : {}),
      ...(secret ? { secret: true } : {}),
      ...(typeof value.format === "string" ? { format: value.format } : {}),
      ...(typeof value.uniqueItems === "boolean" ? { uniqueItems: value.uniqueItems } : {}),
      ...("default" in value ? { defaultValue: value.default } : {}),
      ...Object.fromEntries(
        ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"].flatMap((key) =>
          typeof value[key] === "number" ? [[key, value[key]]] : [],
        ),
      ),
    });
  }
  return fields;
}

/** Return errors keyed by field name without silently coercing user input. */
export function validateAcpInputResponse(
  schema: Record<string, unknown>,
  response: AcpInputResponse,
  supplied?: Partial<AcpInputValidationLabels>,
): Record<string, string> {
  if (response.action !== "accept") return {};
  const labels = { ...defaultValidationLabels, ...supplied };
  const fields = parseAcpInputFields(schema);
  if (!fields) return { _schema: labels.unsupportedForm };
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const value = response.content?.[field.name];
    const absent = value === undefined || value === null || value === "";
    if (absent) {
      if (field.required) errors[field.name] = labels.required;
      continue;
    }
    if (field.type === "string") {
      if (typeof value !== "string") errors[field.name] = labels.text;
      else if (field.options && !field.options.some((option) => option.value === value))
        errors[field.name] = labels.choice;
      else if (field.minLength !== undefined && Array.from(value).length < field.minLength)
        errors[field.name] = labels.minLength(field.minLength);
      else if (field.maxLength !== undefined && Array.from(value).length > field.maxLength)
        errors[field.name] = labels.maxLength(field.maxLength);
    } else if (field.type === "number" || field.type === "integer") {
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (field.type === "integer" && !Number.isInteger(value))
      )
        errors[field.name] = field.type === "integer" ? labels.integer : labels.number;
      else if (field.minimum !== undefined && value < field.minimum)
        errors[field.name] = labels.minimum(field.minimum);
      else if (field.maximum !== undefined && value > field.maximum)
        errors[field.name] = labels.maximum(field.maximum);
    } else if (field.type === "boolean") {
      if (typeof value !== "boolean") errors[field.name] = labels.boolean;
    } else if (
      !Array.isArray(value) ||
      value.some(
        (item) =>
          typeof item !== "string" ||
          (field.options && !field.options.some((option) => option.value === item)),
      )
    )
      errors[field.name] = labels.multiChoice;
    else if ((field.options || field.uniqueItems) && new Set(value).size !== value.length)
      errors[field.name] = labels.unique;
    else if (
      (field.required && value.length === 0) ||
      (field.minItems !== undefined && value.length < field.minItems)
    )
      errors[field.name] = labels.minItems(field.minItems ?? 1);
    else if (field.maxItems !== undefined && value.length > field.maxItems)
      errors[field.name] = labels.maxItems(field.maxItems);
  }
  return errors;
}
