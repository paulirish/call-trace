import { test, describe } from 'node:test';
import assert from 'node:assert';
import { instrumentCode } from '../src/instrumenter.ts';

function evaluateInstrumented(instrumented: string) {
  const fn = new Function('console', `${instrumented}; return { _$wɔk, report: _$wɔk.getReport() };`);
  const mockConsole = { log: () => {}, error: () => {} };
  return fn(mockConsole);
}

describe('modern-call-trace instrumenter', () => {

  test('should instrument and trace basic FunctionDeclaration', () => {
    const code = `
      function add(a, b) {
        return a + b;
      }
      add(2, 3);
    `;
    const instrumented = instrumentCode(code, { fileName: 'test-basic.js' });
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
    const instrumented = instrumentCode(code, { fileName: 'test-arrow-block.js' });
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', '(anon arrow)_2_23']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, '(anon arrow)');
  });

  test('should instrument and trace arrow functions with expression body', () => {
    const code = `
      const subtract = (a, b) => a - b;
      subtract(10, 3);
    `;
    const instrumented = instrumentCode(code, { fileName: 'test-arrow-expr.js' });
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', '(anon arrow)_2_23']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, '(anon arrow)');
  });

  test('should instrument and trace methods with literal property keys', () => {
    const code = `
      const obj = {
        'my-literal-method': function() {
          return 42;
        }
      };
      obj['my-literal-method']();
    `;
    const instrumented = instrumentCode(code, { fileName: 'test-literal-key.js' });
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', 'my-literal-method_3_29']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, 'my-literal-method');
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
    const instrumented = instrumentCode(code, { fileName: 'test-class.js' });
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.deepEqual(_$wɔk.fns, ['', 'square_3_14']);
    assert.deepEqual(_$wɔk.t, [1, -1]);
    assert.equal(report.head.children[0].functionName, 'square');
  });

  test('should support timing flag and collect performance timestamps', () => {
    const code = `
      function wait() {
        return 'done';
      }
      wait();
    `;
    const instrumented = instrumentCode(code, { fileName: 'test-time.js', time: true });
    const { _$wɔk, report } = evaluateInstrumented(instrumented);

    assert.ok((_$wɔk as any).d);
    assert.equal((_$wɔk as any).d.length, 2);
    assert.ok(report.startTime >= 0);
    assert.ok(report.endTime >= report.startTime);
  });

});
