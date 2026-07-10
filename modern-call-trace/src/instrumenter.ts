import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import MagicString from 'magic-string';
import { createProfile } from './profile.ts';

export interface InstrumentOptions {
  fileName: string;
  time?: boolean;
}

export function instrumentCode(src: string, options: InstrumentOptions): string {
  const ast = acorn.parse(src, {
    sourceType: 'module',
    ecmaVersion: 'latest',
    allowHashBang: true,
    locations: true,
    ranges: true,
  });

  const s = new MagicString(src);
  const TRACE_VAR = '_$wɔk';

  interface FunctionInfo {
    id: number;
    name: string;
    locString: string;
    node: any;
    needReturnVar: boolean;
  }

  const functions: FunctionInfo[] = [];

  function functionIdFromAssignment(node: any): string {
    if (node.type === 'Identifier') {
      return node.name;
    }
    if (node.type !== 'MemberExpression') {
      return '(anonymous)';
    }
    let propertyName = '';
    if (!node.computed) {
      propertyName = node.property.name;
    } else {
      if (node.property.type === 'Literal') {
        propertyName = String(node.property.value);
      } else {
        propertyName = '(anonymous)';
      }
    }
    const objectName = functionIdFromAssignment(node.object);
    return `${objectName}.${propertyName}`.replace('prototype.', '');
  }

  function getFunctionName(node: any, parent: any): string {
    if (node.type === 'ArrowFunctionExpression') {
      return '(anon arrow)';
    }
    if (node.type === 'FunctionDeclaration') {
      return node.id ? node.id.name : '(anonymous)';
    }
    if (node.type === 'FunctionExpression') {
      if (node.id?.name) {
        return node.id.name;
      }
      if (parent) {
        if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') {
          return parent.id.name;
        }
        if (parent.type === 'AssignmentExpression') {
          return functionIdFromAssignment(parent.left);
        }
        if (parent.type === 'Property' || parent.type === 'PropertyDefinition' || parent.type === 'MethodDefinition') {
          if (parent.key && parent.key.type === 'Identifier') {
            return parent.key.name;
          }
          if (parent.key && parent.key.type === 'Literal') {
            return String(parent.key.value);
          }
        }
      }
    }
    return '(anonymous)';
  }

  walk.ancestor(ast, {
    FunctionDeclaration(node: any, ancestors: any[]) {
      registerFunction(node, ancestors);
    },
    FunctionExpression(node: any, ancestors: any[]) {
      registerFunction(node, ancestors);
    },
    ArrowFunctionExpression(node: any, ancestors: any[]) {
      registerFunction(node, ancestors);
    },
    ReturnStatement(node: any, ancestors: any[]) {
      for (let i = ancestors.length - 2; i >= 0; i--) {
        const ancestor = ancestors[i];
        if (
          ancestor.type === 'FunctionDeclaration' ||
          ancestor.type === 'FunctionExpression' ||
          ancestor.type === 'ArrowFunctionExpression'
        ) {
          const fnInfo = functions.find((f) => f.node === ancestor);
          if (fnInfo && node.argument) {
            fnInfo.needReturnVar = true;
          }
          break;
        }
      }
    }
  });

  function registerFunction(node: any, ancestors: any[]) {
    const parent = ancestors[ancestors.length - 2];
    const name = getFunctionName(node, parent);
    const line = node.loc.start.line;
    const col = node.loc.start.column;
    const locString = `${name}_${line}_${col}`;
    const id = functions.length + 1;

    functions.push({
      id,
      name,
      locString,
      node,
      needReturnVar: false,
    });
  }

  for (const fn of functions) {
    const { node, id } = fn;

    if (node.type === 'ArrowFunctionExpression' && node.body.type !== 'BlockStatement') {
      s.appendLeft(node.body.start, `{\n${TRACE_VAR}.in(${id}); let ${TRACE_VAR}Var; return ${TRACE_VAR}Var = `);
      s.appendRight(node.body.end, `, ${TRACE_VAR}.out(${id}), ${TRACE_VAR}Var;\n}`);
    } else {
      s.appendRight(node.body.start + 1, `\n${TRACE_VAR}.in(${id});`);
      s.appendLeft(node.body.end - 1, `\n${TRACE_VAR}.out(${id});`);
    }
  }

  walk.ancestor(ast, {
    ReturnStatement(node: any, ancestors: any[]) {
      let containingFn: FunctionInfo | undefined;
      for (let i = ancestors.length - 2; i >= 0; i--) {
        const ancestor = ancestors[i];
        if (
          ancestor.type === 'FunctionDeclaration' ||
          ancestor.type === 'FunctionExpression' ||
          ancestor.type === 'ArrowFunctionExpression'
        ) {
          containingFn = functions.find((f) => f.node === ancestor);
          break;
        }
      }

      if (!containingFn) return;
      if (containingFn.node.type === 'ArrowFunctionExpression' && containingFn.node.body.type !== 'BlockStatement') {
        return;
      }

      const { id } = containingFn;
      if (!node.argument) {
        s.overwrite(node.start, node.end, `return ${TRACE_VAR}.out(${id}), void 0;`);
      } else {
        s.overwrite(node.start, node.argument.start, `return ${TRACE_VAR}Var = `);
        s.appendRight(node.argument.end, `, ${TRACE_VAR}.out(${id}), ${TRACE_VAR}Var`);
      }
    }
  });

  for (const fn of functions) {
    if (fn.needReturnVar) {
      if (fn.node.body.type === 'BlockStatement') {
        s.appendRight(fn.node.body.start + 1, ` let ${TRACE_VAR}Var;`);
      }
    }
  }

  const fileNamesList = [''].concat(functions.map(f => f.locString));

  let preamble = `const ${TRACE_VAR} = {\n` +
    `  file: ${JSON.stringify(options.fileName)},\n` +
    `  fns: ${JSON.stringify(fileNamesList)},\n` +
    `  t: [],\n`;

  if (options.time) {
    preamble +=
      '  d: [],\n' +
      '  in(id) { this.t.push(id); this.d.push(performance.now()); },\n' +
      '  out(id) { this.t.push(-id); this.d.push(performance.now()); },\n';
  } else {
    preamble +=
      '  in(id) { this.t.push(id); },\n' +
      '  out(id) { this.t.push(-id); },\n';
  }

  preamble += '  getReport() { return this._createProfile(this); },\n' +
      '  _createProfile: ' + createProfile.toString() + '\n';
  preamble += '};\n';

  return preamble + s.toString();
}
