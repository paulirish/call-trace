/**
 * Create a Chrome debugging CPUProfile object from a trace object.
 * https://chromedevtools.github.io/debugger-protocol-viewer/Profiler/#type-CPUProfile
 */
export function createProfile(traceInfo: { file: string; fns: string[]; t: number[]; d?: number[] }) {
  class CPUProfileNode {
    functionName: string;
    scriptId: string;
    url: string;
    lineNumber: number;
    columnNumber: number;
    hitCount: number;
    callUID: number;
    children: CPUProfileNode[];
    deoptReason: string;
    id: number;
    positionTicks: any[];

    constructor(fileName: string, fnName: string, callUID: number, id: number) {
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
      this.scriptId = '0';
      this.url = fileName;
      this.hitCount = 0;
      this.callUID = callUID;
      this.children = [];
      this.deoptReason = '';
      this.id = id;
      this.positionTicks = [];
    }
  }

  interface WalkState {
    traceCursor: number;
    fileName: string;
    trace: number[];
    functionMap: string[];
    currentNodeId: number;
    timestamps: number[] | null;
    timestampCounter: number;
    profileSamples: number[];
    profileTimestamps: number[];
  }

  function walkTraceNode(node: CPUProfileNode, walkState: WalkState) {
    while (
      !(node.id === 1 && walkState.traceCursor >= walkState.trace.length) &&
      walkState.trace[walkState.traceCursor] !== -node.callUID
    ) {
      if (walkState.traceCursor >= walkState.trace.length) {
        throw new Error('trace ended before exiting all entered functions');
      }

      const childCallUid = walkState.trace[walkState.traceCursor];
      if (childCallUid < 0) {
        throw new Error('invalid trace: exit of function not currently inside.');
      }

      let childNode = node.children.find((c) => c.callUID === childCallUid);
      if (!childNode) {
        childNode = new CPUProfileNode(
          walkState.fileName,
          walkState.functionMap[childCallUid],
          childCallUid,
          walkState.currentNodeId++
        );
        node.children.push(childNode);
      }

      childNode.hitCount++;
      walkState.profileSamples.push(childNode.id);
      let childEnterUs: number;
      if (walkState.timestamps) {
        childEnterUs = walkState.timestamps[walkState.traceCursor] * 1000;
      } else {
        childEnterUs = walkState.timestampCounter++ * 1000;
      }
      walkState.profileTimestamps.push(Math.floor(childEnterUs));

      walkState.traceCursor++;

      walkTraceNode(childNode, walkState);

      if (walkState.timestamps) {
        childNode.hitCount++;
        walkState.profileSamples.push(childNode.id);
        const childExitUs = walkState.timestamps[walkState.traceCursor] * 1000;
        walkState.profileTimestamps.push(Math.floor(childExitUs));

        walkState.traceCursor++;

        node.hitCount++;
        walkState.profileSamples.push(node.id);
        const selfReentryUs = childExitUs + 1;
        walkState.profileTimestamps.push(Math.floor(selfReentryUs));
      } else {
        walkState.traceCursor++;
      }
    }
  }

  const head = new CPUProfileNode('', '(root)_0_0', traceInfo.fns.length, 1);

  const walkState: WalkState = {
    traceCursor: 0,
    fileName: traceInfo.file,
    trace: traceInfo.t,
    functionMap: traceInfo.fns,
    currentNodeId: 2,
    timestamps: traceInfo.d ? traceInfo.d : null,
    timestampCounter: 0,
    profileSamples: [],
    profileTimestamps: [],
  };

  walkTraceNode(head, walkState);

  let startTime: number;
  let endTime: number;
  if (traceInfo.d) {
    startTime = traceInfo.d[0];
    endTime = traceInfo.d[traceInfo.d.length - 1];
  } else {
    startTime = 0;
    endTime = walkState.timestampCounter;
  }

  return {
    head,
    startTime: startTime / 1000,
    endTime: endTime / 1000,
    samples: walkState.profileSamples,
    timestamps: walkState.profileTimestamps,
  };
}
