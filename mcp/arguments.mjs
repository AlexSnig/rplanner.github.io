// Checks the arguments of a tool and says what is wrong so that an agent can repair the call without guessing.
import { Ajv } from 'ajv';
import { createRequire } from 'node:module';

const { closest } = createRequire(import.meta.url)('../files/js/v2/agent-search.js');
const ajv = new Ajv({ allErrors: true, strict: false, verbose: true });

const show = value => { const text = JSON.stringify(value) ?? 'nothing'; return text.length > 80 ? text.slice(0, 80) + '…' : text; };
const shape = ({ type, properties = {}, required = [] }) => type !== 'object' ? type : `{${Object.keys(properties).map(name => required.includes(name) ? name : name + '?').join(', ')}}`;

function explain({ keyword, params, message, data, parentSchema, instancePath }) {
  const at = 'arguments' + instancePath, about = parentSchema.description ? ` (${parentSchema.description.replace(/\.$/, '')})` : '';
  switch (keyword) {
    case 'additionalProperties': {
      const names = Object.keys(parentSchema.properties ?? {}), wrong = params.additionalProperty, meant = closest(wrong, names);
      return `${at} has an unknown "${wrong}". ${meant ? `Did you mean "${meant}"? ` : ''}It takes: ${names.join(', ')}`;
    }
    case 'required': {
      const { description } = parentSchema.properties?.[params.missingProperty] ?? {};
      return `${at} ${message}${description ? ` (${description.replace(/\.$/, '')})` : ''}${params.missingProperty === 'revision' ? '. get_overview returns it' : ''}`;
    }
    case 'enum': return `${at} must be one of ${params.allowedValues.map(value => JSON.stringify(value)).join(', ')}, not ${show(data)}${about}`;
    case 'anyOf': return `${at} must be ${parentSchema.anyOf.map(shape).join(' or ')}, not ${show(data)}`;
    default: return `${at} ${message}, not ${show(data)}${about}`;
  }
}

// Returns a function that throws an Error for wrong arguments.
export function argumentsCheck(schema) {
  const validate = ajv.compile(schema);
  return args => {
    if (validate(args)) return;
    // Every branch of an "anyOf" reports its own errors. The one line about the choice says more than all of them.
    const choices = validate.errors.filter(({ keyword }) => keyword === 'anyOf').map(({ schemaPath }) => schemaPath);
    const errors = validate.errors.filter(({ keyword, schemaPath }) => keyword === 'anyOf' || !choices.some(path => schemaPath.startsWith(path + '/')));
    // A value of a wrong type is not in the list of allowed values either: one line is enough.
    const places = new Set(errors.filter(({ keyword }) => keyword === 'enum').map(({ instancePath }) => instancePath));
    const lines = errors.filter(({ keyword, instancePath }) => keyword !== 'type' || !places.has(instancePath)).map(explain);
    throw new Error('Invalid arguments: ' + lines.slice(0, 5).join('; ') + (lines.length > 5 ? `; and ${lines.length - 5} more` : '') + '.');
  };
}
