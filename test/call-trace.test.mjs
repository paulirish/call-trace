import { test, describe } from 'node:test';
import assert from 'node:assert';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const tempFile = path.resolve('test-temp-input.js');

function runCallTrace(code, args = '') {
  fs.writeFileSync(tempFile, code, 'utf8');
  try {
    const instrumented = execSync(`node call-trace.js ${tempFile} ${args}`, { encoding: 'utf8' });
    return instrumented;
  } finally {
    if (fs.existsSync(tempFile)) {
      fs.unlinkSync(tempFile);
    }
  }
}

function evaluateInstrumented(instrumented) {
  // We can evaluate the code, and return _$wɔk and getReport()
  const fn = new Function('console', `${instrumented}; return { _$wɔk, report: _$wɔk.getReport() };`);
  const mockConsole = { log: () => {}, error: () => {} };
  return fn(mockConsole);
}

describe('call-trace instrumenter', () => {

  test('should instrument and trace basic FunctionDeclaration', () => {
    const code = `
      function add(a, b) {
        return a + b;
      }
      add(2, 3);
    `;
    const instrumented = runCallTrace(code);
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', 'add_2_6']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, 'add');
    assert.equal(report.head.children[0].hitCount, 1);
  });

  test('should instrument and trace arrow functions with block body', () => {
    const code = `
      const multiply = (a, b) => {
        return a * b;
      };
      multiply(3, 4);
    `;
    const instrumented = runCallTrace(code);
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', '(anon arrow)_2_23']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, '(anon arrow)');
    assert.equal(report.head.children[0].hitCount, 1);
  });

  test('should instrument and trace arrow functions with expression body', () => {
    const code = `
      const subtract = (a, b) => a - b;
      subtract(10, 3);
    `;
    const instrumented = runCallTrace(code);
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', '(anon arrow)_2_23']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, '(anon arrow)');
    assert.equal(report.head.children[0].hitCount, 1);
  });

  test('should instrument and trace FunctionExpression inside object with literal key', () => {
    const code = `
      const obj = {
        'my-literal-method': function() {
          return 42;
        }
      };
      obj['my-literal-method']();
    `;
    const instrumented = runCallTrace(code);
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', 'my-literal-method_3_29']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, 'my-literal-method');
    assert.equal(report.head.children[0].hitCount, 1);
  });

  test('should safely parse anonymous export default FunctionDeclaration', () => {
    const code = `
      export default function() {
        return 'esm';
      }
    `;
    const instrumented = runCallTrace(code);

    // Check that output contains the anonymous function name registration
    assert.match(instrumented, /'\(anonymous\)_\d+_\d+'/);
  });

  test('should instrument and trace class methods', () => {
    const code = `
      class Calculator {
        square(x) {
          return x * x;
        }
      }
      const calc = new Calculator();
      calc.square(5);
    `;
    const instrumented = runCallTrace(code);
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', 'square_3_14']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, 'square');
  });

  test('should support timing flag and collect timestamps', () => {
    const code = `
      function wait() {
        return 'done';
      }
      wait();
    `;
    const instrumented = runCallTrace(code, '--time');
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.ok(_$wɔk.d);
    assert.equal(_$wɔk.d.length, 2);
    assert.ok(report.startTime >= 0);
    assert.ok(report.endTime >= report.startTime);
  });

});
