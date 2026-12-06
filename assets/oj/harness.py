# Judge harness shared by the in-browser OJ (Pyodide worker) and tests/oj_check.py.
import io, sys, json, traceback, warnings
import numpy as np

USER_FILE = '<你的代码>'


def close(actual, expected, what='', tol=1e-6):
    try:
        a = np.asarray(actual, dtype=float)
    except Exception:
        raise AssertionError(f'{what}：返回值无法转成数组（得到 {type(actual).__name__}）')
    b = np.asarray(expected, dtype=float)
    if a.shape != b.shape:
        raise AssertionError(f'{what}：形状不对，期望 {b.shape}，得到 {a.shape}')
    if not np.allclose(a, b, rtol=1e-5, atol=tol):
        diff = np.nanmax(np.abs(a - b)) if a.size else 0
        raise AssertionError(f'{what}：数值不对，最大误差 {diff:.3g}')


def _user_lines(tb):
    frames = [f for f in traceback.extract_tb(tb) if f.filename == USER_FILE]
    return ''.join(f'  第 {f.lineno} 行，{f.name}: {f.line or ""}\n' for f in frames[-3:])


def run(code, tests, seed=0):
    out = io.StringIO()
    old = sys.stdout
    sys.stdout = out
    warnings.simplefilter('ignore')
    try:
        ns = {'__name__': '__oj__'}
        try:
            exec(compile(code, USER_FILE, 'exec'), ns)
        except Exception as e:
            return {'error': f'{type(e).__name__}: {e}\n' + _user_lines(e.__traceback__), 'results': [], 'stdout': out.getvalue()[-4000:]}
        env = {'np': np, 'close': close, 'rng': np.random.default_rng(seed)}
        exec(tests, env)
        results = []
        for name, fn in list(env.items()):
            if not (name.startswith('test_') and callable(fn)):
                continue
            label = name[5:]
            try:
                fn(ns)
                results.append({'name': label, 'ok': True})
            except AssertionError as e:
                results.append({'name': label, 'ok': False, 'msg': str(e) or '断言失败'})
            except Exception as e:
                where = _user_lines(e.__traceback__)
                results.append({'name': label, 'ok': False, 'msg': f'{type(e).__name__}: {e}' + ('\n' + where if where else '')})
        return {'results': results, 'stdout': out.getvalue()[-4000:]}
    finally:
        sys.stdout = old


def run_json(code, tests):
    return json.dumps(run(code, tests))
