"""Unify Workflows helper for Python 3.8+ (standard library only).

A workflow prints one JSON line per UI change:

    ::unify::{"op":"set","id":"progress","element":{...}}

Import this module and use the helpers below; they clamp values to the
engine's limits and coalesce repeated updates of one id to ten per second.

    import unify_workflow as wf
    wf.text("intro", "Starting")
    steps = wf.Steps("steps", ["Load", "Render"])
    steps.start(0)
    ...
    wf.result(True, "Rendered 3 frames")
"""

import atexit
import json
import os
import sys
import threading
import time

LINE_PREFIX = '::unify::'
FLUSH_WINDOW_SECONDS = 0.1

MAX_ELEMENTS = 24
MAX_GALLERY_ITEMS = 4
MAX_CANDIDATE_ITEMS = 4
MAX_STAT_ITEMS = 4
MAX_STEPS = 20
MAX_SUB_STEPS = 12
MAX_QUEUE_ITEMS = 200
MAX_TABLE_ROWS = 50
MAX_TABLE_COLUMNS = 4
MAX_PROPERTY_ITEMS = 12
MAX_CODE_LINES = 40
MAX_CHART_SERIES = 3
MAX_CHART_POINTS = 200
MAX_TREND_POINTS = 40
MAX_FILE_ITEMS = 50
MAX_TEXT_CHARS = 2000

ITEM_STATES = ('pending', 'active', 'done', 'failed', 'skipped', 'cancelled')
TONES = ('info', 'success', 'warning', 'error', 'waiting')
CANDIDATE_STATES = ('running', 'candidate', 'best', 'rejected')
DELTA_TONES = ('ok', 'error', 'neutral')
COMPARE_MODES = ('slider', 'side')
ROW_TYPES = ('preview', 'compare', 'chart', 'stats', 'notice', 'text', 'properties', 'files')
ELEMENT_TYPES = (
    'steps', 'progress', 'text', 'preview', 'gallery', 'candidates', 'compare',
    'stats', 'items', 'chart', 'notice', 'table', 'properties', 'code', 'files', 'row',
)

_pending = {}
_last_flush = time.monotonic()
_timer = None
_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Output and coalescing
# ---------------------------------------------------------------------------

_write_lock = threading.Lock()


def _write(message):
    """Write one protocol line to the real process stdout and flush it immediately.

    Uses sys.__stdout__ so a script that redirects sys.stdout (contextlib.redirect_stdout) never captures
    card messages, and a lock so the coalescing timer thread cannot interleave two lines.
    """
    try:
        line = LINE_PREFIX + json.dumps(message, ensure_ascii=False, separators=(',', ':')) + '\n'
        stream = sys.__stdout__ or sys.stdout
        with _write_lock:
            stream.write(line)
            stream.flush()
    except Exception:
        pass


def _flush_pending():
    """Emit every queued set/remove and clear the queue."""
    global _pending, _timer, _last_flush

    with _lock:
        queued = list(_pending.items())
        _pending = {}
        _timer = None
        _last_flush = time.monotonic()

    for element_id, item in queued:
        if item is None:
            _write({'op': 'remove', 'id': element_id})
        else:
            _write({'op': 'set', 'id': element_id, 'element': item})


def _schedule_flush():
    global _timer

    with _lock:
        if _timer is not None:
            return
        delay = FLUSH_WINDOW_SECONDS - (time.monotonic() - _last_flush)
        if delay < 0:
            delay = 0
        timer = threading.Timer(delay, _flush_pending)
        timer.daemon = True
        _timer = timer
        timer.start()


def _queue(element_id, element):
    """Queue a set (element) or remove (None) and flush when the window is open."""
    with _lock:
        _pending[element_id] = element
        elapsed = time.monotonic() - _last_flush

    if elapsed >= FLUSH_WINDOW_SECONDS:
        _flush_pending()
    else:
        _schedule_flush()


atexit.register(_flush_pending)


# ---------------------------------------------------------------------------
# Environment
# ---------------------------------------------------------------------------

def inputs():
    """Return the validated inputs object (empty dict when absent)."""
    raw = os.environ.get('UNIFY_WORKFLOW_INPUTS', '')
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except Exception:
        return {}
    if isinstance(value, dict):
        return value
    return {}


def run_dir():
    """Return the absolute run output folder (empty string when unset)."""
    return os.environ.get('UNIFY_WORKFLOW_RUN_DIR', '')


def workflow_dir():
    """Return the workflow folder (empty string when unset)."""
    return os.environ.get('UNIFY_WORKFLOW_DIR', '')


# ---------------------------------------------------------------------------
# Low-level operations
# ---------------------------------------------------------------------------

def set(element_id, element):
    """Create or replace an element. Bad input is ignored, never raised."""
    try:
        if not isinstance(element, dict):
            return
        if element.get('type') not in ELEMENT_TYPES:
            return
        _queue(str(element_id), element)
    except Exception:
        pass


def remove(element_id):
    """Remove an element by id."""
    try:
        _queue(str(element_id), None)
    except Exception:
        pass


def hide_log():
    """Hide the auto Log on the card."""
    _write({'op': 'log', 'hidden': True})


def show_log():
    """Show the auto Log on the card."""
    _write({'op': 'log', 'hidden': False})


def result(ok, summary, outputs=None):
    """Flush pending elements, then report the final result."""
    try:
        _flush_pending()
        message = {'op': 'result', 'ok': bool(ok), 'summary': str(summary)}
        if isinstance(outputs, dict):
            message['outputs'] = outputs
        elif outputs is not None:
            message['outputs'] = {'value': outputs}
        _write(message)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Small coercion helpers
# ---------------------------------------------------------------------------

def _text(value, limit=MAX_TEXT_CHARS):
    try:
        return str(value)[:limit]
    except Exception:
        return ''


def _number(value, default=0.0):
    try:
        number = float(value)
    except Exception:
        return default
    if number != number or number in (float('inf'), float('-inf')):
        return default
    return number


def _clamp(value, low, high):
    number = _number(value, low)
    if number < low:
        return low
    if number > high:
        return high
    return number


def _list(value):
    if isinstance(value, list):
        return value
    if isinstance(value, tuple):
        return list(value)
    if value is None:
        return []
    return [value]


def _state(value, fallback='pending'):
    return value if value in ITEM_STATES else fallback


def _step(label, state='pending', detail=None, children=None):
    item = {'label': _text(label), 'state': _state(state)}
    if detail is not None:
        item['detail'] = _text(detail)
    if children is not None:
        item['children'] = children[:MAX_SUB_STEPS]
    return item


def _source(value):
    if isinstance(value, str) and value:
        return value
    return None


# ---------------------------------------------------------------------------
# Steps
# ---------------------------------------------------------------------------

class Steps:
    """A fixed plan. Every change resends the whole element."""

    def __init__(self, element_id, labels):
        self.id = str(element_id)
        self.items = []
        for label in _list(labels)[:MAX_STEPS]:
            self.items.append(_step(label))
        self._emit()

    def _emit(self):
        set(self.id, {'type': 'steps', 'items': self.items})

    def _item(self, index):
        try:
            index = int(index)
        except Exception:
            return None
        if index < 0 or index >= len(self.items):
            return None
        return self.items[index]

    def start(self, index):
        item = self._item(index)
        if item is not None:
            item['state'] = 'active'
            self._emit()

    def done(self, index, detail=None):
        item = self._item(index)
        if item is not None:
            item['state'] = 'done'
            if detail is not None:
                item['detail'] = _text(detail)
            self._emit()

    def fail(self, index, detail=None):
        item = self._item(index)
        if item is not None:
            item['state'] = 'failed'
            if detail is not None:
                item['detail'] = _text(detail)
            self._emit()

    def skip(self, index):
        item = self._item(index)
        if item is not None:
            item['state'] = 'skipped'
            self._emit()

    def sub(self, index, labels):
        """Return a child Steps whose changes appear under item `index`."""
        item = self._item(index)
        if item is None:
            return Steps(str(self.id) + '-sub', [])
        return _SubSteps(self, index, labels)


class _SubSteps(Steps):
    def __init__(self, parent, index, labels):
        self.parent = parent
        self.parent_index = index
        self.id = parent.id
        self.items = []
        for label in _list(labels)[:MAX_SUB_STEPS]:
            self.items.append(_step(label))
        self._emit()

    def _emit(self):
        parent_item = self.parent._item(self.parent_index)
        if parent_item is None:
            return
        parent_item['children'] = self.items[:MAX_SUB_STEPS]
        self.parent._emit()


# ---------------------------------------------------------------------------
# Progress
# ---------------------------------------------------------------------------

class Progress:
    """One long loop. Pass a list as `max` for a segmented bar."""

    def __init__(self, element_id, label, max_value=100):
        self.id = str(element_id)
        self.label = _text(label)
        self.segments = None
        self.rate = None
        self.eta = None

        if isinstance(max_value, (list, tuple)):
            labels = [str(item) for item in max_value][:MAX_STEPS]
            self.max = max(1, len(labels))
            self.segments = [{'label': _text(item), 'state': 'pending'} for item in labels]
            self.value = 0
        else:
            self.max = _clamp(max_value, 1, 1e12)
            self.value = 0
        self._emit()

    def _emit(self):
        element = {
            'type': 'progress',
            'label': self.label,
            'value': self.value,
            'max': self.max,
        }
        if self.segments is not None:
            element['segments'] = self.segments
        if self.rate is not None:
            element['rate'] = self.rate
        if self.eta is not None:
            element['eta'] = self.eta
        set(self.id, element)

    def update(self, value, rate=None, eta=None):
        self.value = _clamp(value, 0, self.max)
        if rate is not None:
            self.rate = _text(rate)
        if eta is not None:
            self.eta = _text(eta)
        self._emit()

    def stage(self, index):
        """Advance a segmented bar to `index` (earlier done, later pending)."""
        try:
            index = int(index)
        except Exception:
            return
        if self.segments is None:
            self.update(index)
            return
        for position, segment in enumerate(self.segments):
            if position < index:
                segment['state'] = 'done'
            elif position == index:
                segment['state'] = 'active'
            else:
                segment['state'] = 'pending'
        self.value = _clamp(index, 0, self.max)
        self._emit()


# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------

class Items:
    """A batch of named items (frames, files, jobs)."""

    def __init__(self, element_id, names=None):
        self.id = str(element_id)
        self.items = []
        for name in _list(names):
            self._append(name)
        self._emit()

    def _append(self, name):
        if len(self.items) >= MAX_QUEUE_ITEMS:
            return None
        item = {'name': _text(name), 'state': 'pending'}
        self.items.append(item)
        return item

    def _find(self, name):
        wanted = _text(name)
        for item in self.items:
            if item['name'] == wanted:
                return item
        return self._append(wanted)

    def _emit(self):
        done = 0
        failed = 0
        for item in self.items:
            if item['state'] == 'done':
                done += 1
            elif item['state'] == 'failed':
                failed += 1
        summary = '%d / %d done' % (done, len(self.items))
        if failed:
            summary += ' \u00b7 %d failed' % failed
        set(self.id, {
            'type': 'items',
            'summary': summary,
            'done': done,
            'total': len(self.items),
            'items': self.items,
        })

    def add(self, name):
        self._append(name)
        self._emit()

    def start(self, name):
        item = self._find(name)
        if item is not None:
            item['state'] = 'active'
            item.pop('progress', None)
            self._emit()

    def progress(self, name, value):
        item = self._find(name)
        if item is not None:
            item['state'] = 'active'
            item['progress'] = _clamp(value, 0, 1)
            self._emit()

    def done(self, name, value=None):
        item = self._find(name)
        if item is not None:
            item['state'] = 'done'
            item.pop('progress', None)
            if value is not None:
                item['value'] = _text(value)
            self._emit()

    def fail(self, name, value=None):
        item = self._find(name)
        if item is not None:
            item['state'] = 'failed'
            item.pop('progress', None)
            if value is not None:
                item['value'] = _text(value)
            self._emit()


# ---------------------------------------------------------------------------
# Chart
# ---------------------------------------------------------------------------

class Chart:
    """Metrics over time; keeps the last 200 points per series."""

    def __init__(self, element_id, label, series_names, unit=None, target=None):
        self.id = str(element_id)
        self.label = _text(label)
        self.unit = _text(unit) if unit is not None else None
        self.target = _number(target, 0) if target is not None else None
        self.series = []
        for name in _list(series_names)[:MAX_CHART_SERIES]:
            self.series.append({'name': _text(name), 'points': []})
        self.value = None
        self._emit()

    def _emit(self):
        element = {
            'type': 'chart',
            'label': self.label,
            'series': self.series,
        }
        if self.unit is not None:
            element['unit'] = self.unit
        if self.target is not None:
            element['target'] = self.target
        if self.value is not None:
            element['value'] = self.value
        set(self.id, element)

    def add(self, series, y):
        target = None
        if isinstance(series, int):
            if 0 <= series < len(self.series):
                target = self.series[series]
        else:
            for item in self.series:
                if item['name'] == _text(series):
                    target = item
                    break
        if target is None:
            return
        value = _number(y, None)
        if value is None:
            return
        target['points'].append(value)
        del target['points'][:-MAX_CHART_POINTS]
        self.value = _text(y)
        self._emit()


# ---------------------------------------------------------------------------
# One-call helpers
# ---------------------------------------------------------------------------

def text(element_id, value):
    set(element_id, {'type': 'text', 'text': _text(value)})


def preview(element_id, src, caption=None, meta=None, live=False, live_label=None):
    source = _source(src)
    if source is None:
        return
    element = {'type': 'preview', 'src': source}
    if caption is not None:
        element['caption'] = _text(caption)
    if meta is not None:
        element['meta'] = _text(meta)
    if live:
        element['live'] = True
        element['liveLabel'] = _text(live_label) if live_label is not None else 'Live'
    set(element_id, element)


def gallery(element_id, srcs, captions=None):
    sources = _list(srcs)[:MAX_GALLERY_ITEMS]
    labels = _list(captions)
    items = []
    for index, src in enumerate(sources):
        source = _source(src)
        if source is None:
            continue
        item = {'src': source}
        if index < len(labels) and labels[index] is not None:
            item['caption'] = _text(labels[index])
        items.append(item)
    if not items:
        return
    set(element_id, {'type': 'gallery', 'items': items})


def candidates(element_id, items, label=None):
    cleaned = []
    for entry in _list(items)[:MAX_CANDIDATE_ITEMS]:
        if isinstance(entry, str):
            entry = {'src': entry}
        if not isinstance(entry, dict):
            continue
        source = _source(entry.get('src'))
        if source is None:
            continue
        item = {'src': source, 'state': entry.get('state') if entry.get('state') in CANDIDATE_STATES else 'candidate'}
        if entry.get('score') is not None:
            item['score'] = _text(entry['score'])
        cleaned.append(item)
    if not cleaned:
        return
    element = {'type': 'candidates', 'items': cleaned}
    if label is not None:
        element['label'] = _text(label)
    set(element_id, element)


def compare(element_id, before, after, mode=None, before_label=None, after_label=None, caption=None):
    before_source = _source(before)
    after_source = _source(after)
    if before_source is None or after_source is None:
        return
    element = {'type': 'compare', 'before': before_source, 'after': after_source}
    if mode in COMPARE_MODES:
        element['mode'] = mode
    if before_label is not None:
        element['beforeLabel'] = _text(before_label)
    if after_label is not None:
        element['afterLabel'] = _text(after_label)
    if caption is not None:
        element['caption'] = _text(caption)
    set(element_id, element)


def stats(element_id, items):
    cleaned = []
    if isinstance(items, dict):
        items = [{'label': key, 'value': value} for key, value in items.items()]
    for entry in _list(items)[:MAX_STAT_ITEMS]:
        if not isinstance(entry, dict) or entry.get('label') is None:
            continue
        item = {'label': _text(entry['label']), 'value': _text(entry.get('value', ''))}
        if entry.get('delta') is not None:
            item['delta'] = _text(entry['delta'])
        if entry.get('tone') in DELTA_TONES:
            item['tone'] = entry['tone']
        trend = entry.get('trend')
        if isinstance(trend, (list, tuple)):
            points = [_number(point, 0) for point in trend]
            item['trend'] = points[-MAX_TREND_POINTS:]
        cleaned.append(item)
    if not cleaned:
        return
    set(element_id, {'type': 'stats', 'items': cleaned})


def notice(element_id, tone, value, until=None):
    element = {
        'type': 'notice',
        'tone': tone if tone in TONES else 'info',
        'text': _text(value),
    }
    if until is not None:
        timestamp = _number(until, 0)
        if timestamp > 0:
            element['until'] = int(timestamp)
    set(element_id, element)


def table(element_id, columns, rows):
    cleaned_columns = [_text(column) for column in _list(columns)[:MAX_TABLE_COLUMNS]]
    if not cleaned_columns:
        return
    cleaned_rows = []
    for row in _list(rows)[:MAX_TABLE_ROWS]:
        if not isinstance(row, (list, tuple)):
            continue
        cells = []
        for cell in row:
            if isinstance(cell, dict):
                state = _state(cell.get('state'), 'pending')
                cells.append({'text': _text(cell.get('text', '')), 'state': state})
            else:
                cells.append(_text(cell))
        cleaned_rows.append(cells)
    set(element_id, {'type': 'table', 'columns': cleaned_columns, 'rows': cleaned_rows})


def properties(element_id, items):
    cleaned = []
    if isinstance(items, dict):
        items = [{'key': key, 'value': value} for key, value in items.items()]
    for entry in _list(items)[:MAX_PROPERTY_ITEMS]:
        if not isinstance(entry, dict) or entry.get('key') is None:
            continue
        item = {'key': _text(entry['key']), 'value': _text(entry.get('value', ''))}
        if entry.get('copy'):
            item['copy'] = True
        cleaned.append(item)
    if not cleaned:
        return
    set(element_id, {'type': 'properties', 'items': cleaned})


def code(element_id, value, path=None, language=None, diff=False, additions=None, deletions=None):
    lines = _text(value, 1_000_000).split('\n')[:MAX_CODE_LINES]
    element = {'type': 'code', 'text': '\n'.join(lines)}
    if path is not None:
        element['path'] = _text(path)
    if language is not None:
        element['language'] = _text(language)
    if diff:
        element['diff'] = True
        if additions is not None:
            element['additions'] = int(_clamp(additions, 0, 1_000_000))
        if deletions is not None:
            element['deletions'] = int(_clamp(deletions, 0, 1_000_000))
    set(element_id, element)


def files(element_id, items):
    cleaned = []
    for entry in _list(items)[:MAX_FILE_ITEMS]:
        if isinstance(entry, str):
            entry = {'path': entry}
        if not isinstance(entry, dict):
            continue
        source = _source(entry.get('path'))
        if source is None:
            continue
        item = {'path': source}
        if entry.get('size') is not None:
            item['size'] = int(_clamp(entry['size'], 0, 1e15))
        cleaned.append(item)
    if not cleaned:
        return
    set(element_id, {'type': 'files', 'items': cleaned})


def row(element_id, left, right):
    if not isinstance(left, dict) or not isinstance(right, dict):
        return
    if left.get('type') not in ROW_TYPES or right.get('type') not in ROW_TYPES:
        return
    set(element_id, {'type': 'row', 'items': [left, right]})


# Keep Python 3.8 output robust on consoles with a legacy code page.
for _stream in (sys.stdout, sys.__stdout__):
    try:
        _stream.reconfigure(encoding='utf-8')
    except Exception:
        pass
