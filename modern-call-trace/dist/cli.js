#!/usr/bin/env node

// src/cli.ts
import fs from "fs";
import path from "path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

// src/instrumenter.ts
import * as acorn from "acorn";
import * as walk from "acorn-walk";
import MagicString from "magic-string";

// src/profile.ts
function createProfile(traceInfo) {
  class CPUProfileNode {
    functionName;
    scriptId;
    url;
    lineNumber;
    columnNumber;
    hitCount;
    callUID;
    children;
    deoptReason;
    id;
    positionTicks;
    constructor(fileName, fnName, callUID, id) {
      const fnDesc = /^(.+)_(\d+)_(\d+)$/.exec(fnName);
      if (fnDesc) {
        this.functionName = fnDesc[1];
        this.lineNumber = parseInt(fnDesc[2], 10);
        this.columnNumber = parseInt(fnDesc[3], 10);
      } else {
        this.functionName = fnName;
        this.lineNumber = 0;
        this.columnNumber = 0;
      }
      this.scriptId = "0";
      this.url = fileName;
      this.hitCount = 0;
      this.callUID = callUID;
      this.children = [];
      this.deoptReason = "";
      this.id = id;
      this.positionTicks = [];
    }
  }
  function walkTraceNode(node, walkState2) {
    while (!(node.id === 1 && walkState2.traceCursor >= walkState2.trace.length) && walkState2.trace[walkState2.traceCursor] !== -node.callUID) {
      if (walkState2.traceCursor >= walkState2.trace.length) {
        throw new Error("trace ended before exiting all entered functions");
      }
      const childCallUid = walkState2.trace[walkState2.traceCursor];
      if (childCallUid < 0) {
        throw new Error("invalid trace: exit of function not currently inside.");
      }
      let childNode = node.children.find((c) => c.callUID === childCallUid);
      if (!childNode) {
        childNode = new CPUProfileNode(
          walkState2.fileName,
          walkState2.functionMap[childCallUid],
          childCallUid,
          walkState2.currentNodeId++
        );
        node.children.push(childNode);
      }
      childNode.hitCount++;
      walkState2.profileSamples.push(childNode.id);
      let childEnterUs;
      if (walkState2.timestamps) {
        childEnterUs = walkState2.timestamps[walkState2.traceCursor] * 1e3;
      } else {
        childEnterUs = walkState2.timestampCounter++ * 1e3;
      }
      walkState2.profileTimestamps.push(Math.floor(childEnterUs));
      walkState2.traceCursor++;
      walkTraceNode(childNode, walkState2);
      if (walkState2.timestamps) {
        childNode.hitCount++;
        walkState2.profileSamples.push(childNode.id);
        const childExitUs = walkState2.timestamps[walkState2.traceCursor] * 1e3;
        walkState2.profileTimestamps.push(Math.floor(childExitUs));
        walkState2.traceCursor++;
        node.hitCount++;
        walkState2.profileSamples.push(node.id);
        const selfReentryUs = childExitUs + 1;
        walkState2.profileTimestamps.push(Math.floor(selfReentryUs));
      } else {
        walkState2.traceCursor++;
      }
    }
  }
  const head = new CPUProfileNode("", "(root)_0_0", traceInfo.fns.length, 1);
  const walkState = {
    traceCursor: 0,
    fileName: traceInfo.file,
    trace: traceInfo.t,
    functionMap: traceInfo.fns,
    currentNodeId: 2,
    timestamps: traceInfo.d ? traceInfo.d : null,
    timestampCounter: 0,
    profileSamples: [],
    profileTimestamps: []
  };
  walkTraceNode(head, walkState);
  let startTime;
  let endTime;
  if (traceInfo.d) {
    startTime = traceInfo.d[0];
    endTime = traceInfo.d[traceInfo.d.length - 1];
  } else {
    startTime = 0;
    endTime = walkState.timestampCounter;
  }
  return {
    head,
    startTime: startTime / 1e3,
    endTime: endTime / 1e3,
    samples: walkState.profileSamples,
    timestamps: walkState.profileTimestamps
  };
}

// src/instrumenter.ts
function instrumentCode(src2, options) {
  const ast = acorn.parse(src2, {
    sourceType: "module",
    ecmaVersion: "latest",
    allowHashBang: true,
    locations: true,
    ranges: true
  });
  const s = new MagicString(src2);
  const TRACE_VAR = "_$w\u0254k";
  const functions = [];
  function functionIdFromAssignment(node) {
    if (node.type === "Identifier") {
      return node.name;
    }
    if (node.type !== "MemberExpression") {
      return "(anonymous)";
    }
    let propertyName = "";
    if (!node.computed) {
      propertyName = node.property.name;
    } else {
      if (node.property.type === "Literal") {
        propertyName = String(node.property.value);
      } else {
        propertyName = "(anonymous)";
      }
    }
    const objectName = functionIdFromAssignment(node.object);
    return `${objectName}.${propertyName}`.replace("prototype.", "");
  }
  function getFunctionName(node, parent) {
    if (node.type === "ArrowFunctionExpression") {
      return "(anon arrow)";
    }
    if (node.type === "FunctionDeclaration") {
      return node.id ? node.id.name : "(anonymous)";
    }
    if (node.type === "FunctionExpression") {
      if (node.id?.name) {
        return node.id.name;
      }
      if (parent) {
        if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier") {
          return parent.id.name;
        }
        if (parent.type === "AssignmentExpression") {
          return functionIdFromAssignment(parent.left);
        }
        if (parent.type === "Property" || parent.type === "PropertyDefinition" || parent.type === "MethodDefinition") {
          if (parent.key && parent.key.type === "Identifier") {
            return parent.key.name;
          }
          if (parent.key && parent.key.type === "Literal") {
            return String(parent.key.value);
          }
        }
      }
    }
    return "(anonymous)";
  }
  walk.ancestor(ast, {
    FunctionDeclaration(node, ancestors) {
      registerFunction(node, ancestors);
    },
    FunctionExpression(node, ancestors) {
      registerFunction(node, ancestors);
    },
    ArrowFunctionExpression(node, ancestors) {
      registerFunction(node, ancestors);
    },
    ReturnStatement(node, ancestors) {
      for (let i = ancestors.length - 2; i >= 0; i--) {
        const ancestor2 = ancestors[i];
        if (ancestor2.type === "FunctionDeclaration" || ancestor2.type === "FunctionExpression" || ancestor2.type === "ArrowFunctionExpression") {
          const fnInfo = functions.find((f) => f.node === ancestor2);
          if (fnInfo && node.argument) {
            fnInfo.needReturnVar = true;
          }
          break;
        }
      }
    }
  });
  function registerFunction(node, ancestors) {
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
      needReturnVar: false
    });
  }
  for (const fn of functions) {
    const { node, id } = fn;
    if (node.type === "ArrowFunctionExpression" && node.body.type !== "BlockStatement") {
      s.appendLeft(node.body.start, `{
${TRACE_VAR}.in(${id}); let ${TRACE_VAR}Var; return ${TRACE_VAR}Var = `);
      s.appendRight(node.body.end, `, ${TRACE_VAR}.out(${id}), ${TRACE_VAR}Var;
}`);
    } else {
      s.appendRight(node.body.start + 1, `
${TRACE_VAR}.in(${id});`);
      s.appendLeft(node.body.end - 1, `
${TRACE_VAR}.out(${id});`);
    }
  }
  walk.ancestor(ast, {
    ReturnStatement(node, ancestors) {
      let containingFn;
      for (let i = ancestors.length - 2; i >= 0; i--) {
        const ancestor2 = ancestors[i];
        if (ancestor2.type === "FunctionDeclaration" || ancestor2.type === "FunctionExpression" || ancestor2.type === "ArrowFunctionExpression") {
          containingFn = functions.find((f) => f.node === ancestor2);
          break;
        }
      }
      if (!containingFn)
        return;
      if (containingFn.node.type === "ArrowFunctionExpression" && containingFn.node.body.type !== "BlockStatement") {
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
      if (fn.node.body.type === "BlockStatement") {
        s.appendRight(fn.node.body.start + 1, ` let ${TRACE_VAR}Var;`);
      }
    }
  }
  const fileNamesList = [""].concat(functions.map((f) => f.locString));
  let preamble = `const ${TRACE_VAR} = {
  file: ${JSON.stringify(options.fileName)},
  fns: ${JSON.stringify(fileNamesList)},
  t: [],
`;
  if (options.time) {
    preamble += "  d: [],\n  in(id) { this.t.push(id); this.d.push(performance.now()); },\n  out(id) { this.t.push(-id); this.d.push(performance.now()); },\n";
  } else {
    preamble += "  in(id) { this.t.push(id); },\n  out(id) { this.t.push(-id); },\n";
  }
  preamble += "  getReport() { return this._createProfile(this); },\n  _createProfile: " + createProfile.toString() + "\n";
  preamble += "};\n";
  return preamble + s.toString();
}

// src/cli.ts
var argv = yargs(hideBin(process.argv)).usage("Usage: modern-call-trace <file> [--time]").demandCommand(1, 1, "Error: You must provide exactly one file to instrument.").option("time", {
  alias: "t",
  type: "boolean",
  default: false,
  describe: "Track function execution time."
}).strict().help().parseSync();
var filePath = argv._[0];
var absolutePath = path.resolve(filePath);
if (!fs.existsSync(absolutePath)) {
  console.error(`Error: File does not exist at ${absolutePath}`);
  process.exit(1);
}
var src = fs.readFileSync(absolutePath, "utf8");
try {
  const instrumented = instrumentCode(src, {
    fileName: filePath,
    time: argv.time
  });
  console.log(instrumented);
} catch (err) {
  console.error(`Error during instrumentation: ${err.message}`);
  process.exit(1);
}
