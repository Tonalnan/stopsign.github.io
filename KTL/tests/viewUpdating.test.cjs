const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../views/viewUpdating.js'), 'utf8');

function createView() {
    const context = vm.createContext({ console });
    vm.runInContext(source, context);
    return vm.runInContext('({ view, views })', context);
}

function addElement(view, id, writes = []) {
    let text = '';
    const element = {};
    for (const property of ['textContent', 'innerText']) {
        Object.defineProperty(element, property, {
            get() { return text; },
            set(value) {
                text = String(value);
                writes.push([id, property, text]);
            }
        });
    }
    view.cached[id] = element;
    return element;
}

test('a paused renderer retains one pending value per field', () => {
    const { view, views } = createView();
    const writes = [];
    const first = addElement(view, 'first', writes);
    const second = addElement(view, 'second', writes);
    for (let value = 0; value < 100000; value++) {
        views.scheduleUpdate('first', value, 'textContent');
        views.scheduleUpdate('second', value * 2, 'textContent');
    }
    assert.equal(view.scheduled.size, 2);
    views.updateScheduled();
    assert.equal(first.textContent, '99999');
    assert.equal(second.textContent, '199998');
    assert.equal(writes.length, 2);
    assert.equal(view.scheduled.size, 0);
});

test('different fields remain separate and follow their last-write order', () => {
    const { view, views } = createView();
    const writes = [];
    const first = addElement(view, 'first', writes);
    addElement(view, 'second', writes);
    views.scheduleUpdate('first', 'old', 'textContent');
    views.scheduleUpdate('first', 'middle', 'innerText');
    views.scheduleUpdate('second', 'other', 'textContent');
    views.scheduleUpdate('first', 'latest', 'textContent');
    assert.equal(view.scheduled.size, 3);
    views.updateScheduled();
    assert.deepEqual(writes, [
        ['first', 'innerText', 'middle'],
        ['second', 'textContent', 'other'],
        ['first', 'textContent', 'latest']
    ]);
    assert.equal(first.textContent, 'latest');
});

test('element and property names cannot collide in a queue key', () => {
    const { view, views } = createView();
    views.scheduleUpdate('a|b', 'first', 'c');
    views.scheduleUpdate('a', 'second', 'b|c');
    assert.equal(view.scheduled.size, 2);
});

test('new updates during a flush are retained for the next frame', () => {
    const { view, views } = createView();
    const writes = [];
    const second = addElement(view, 'second', writes);
    let firstText = '';
    view.cached.first = {
        get textContent() { return firstText; },
        set textContent(value) {
            firstText = value;
            views.scheduleUpdate('second', 'next frame', 'textContent');
        }
    };
    views.scheduleUpdate('first', 'current frame', 'textContent');
    views.updateScheduled();
    assert.equal(firstText, 'current frame');
    assert.equal(second.textContent, '');
    assert.equal(view.scheduled.size, 1);
    views.updateScheduled();
    assert.equal(second.textContent, 'next frame');
    assert.equal(view.scheduled.size, 0);
});

test('an empty flush reuses the empty queue', () => {
    const { view, views } = createView();
    const scheduled = view.scheduled;
    views.updateScheduled();
    assert.equal(view.scheduled, scheduled);
});

test('coalescing preserves queued text after every rendered frame', () => {
    const { view, views } = createView();
    const elements = ['first', 'second', 'third'].map(id => addElement(view, id));
    const expected = ['', '', ''];
    const lastValues = new Map();
    let seed = 42;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let index = 0; index < 20000; index++) {
        const elementIndex = random() % elements.length;
        const property = 'textContent';
        const value = String(random() % 101);
        const key = JSON.stringify([elementIndex, property]);
        // Replay the current textContent-only callers without coalescing.
        if (lastValues.get(key) !== value) {
            expected[elementIndex] = value;
            lastValues.set(key, value);
        }
        views.scheduleUpdate(['first', 'second', 'third'][elementIndex], value, property);
        if (index % 97 === 0) {
            views.updateScheduled();
            assert.deepEqual(elements.map(element => element.textContent), expected);
        }
    }
    views.updateScheduled();
    assert.deepEqual(elements.map(element => element.textContent), expected);
});
