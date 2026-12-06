/* Runs the OJ judge in Pyodide off the main thread, so a runaway loop can be killed. */
var PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.28.3/full/';
importScripts(PYODIDE + 'pyodide.js');
var ready = null;

function init(harnessUrl) {
  if (!ready) {
    ready = (async function () {
      var py = await loadPyodide({ indexURL: PYODIDE });
      await py.loadPackage('numpy');
      var src = await (await fetch(harnessUrl)).text();
      py.runPython(src);
      return py;
    })();
  }
  return ready;
}

self.onmessage = async function (e) {
  var msg = e.data;
  try {
    var py = await init(msg.harnessUrl);
    if (msg.type === 'warmup') { self.postMessage({ type: 'ready' }); return; }
    var run = py.globals.get('run_json');
    var out = run(msg.code, msg.tests);
    run.destroy();
    self.postMessage({ type: 'result', id: msg.id, data: JSON.parse(out) });
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, text: String(err && err.message || err) });
  }
};
