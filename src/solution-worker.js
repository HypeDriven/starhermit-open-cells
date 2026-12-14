import "./rules.js";
import "./solver.js";

globalThis.onmessage = ({ data }) => {
  const solution = globalThis.OCSolver.recover(data.current, data.history, globalThis.reportProgress);
  globalThis.postMessage(solution);
};
