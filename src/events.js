'use strict';
// One event bus for the whole engine, plus long-running tasks with progress.
const { EventEmitter } = require('events');
const crypto = require('crypto');

const bus = new EventEmitter();
bus.setMaxListeners(100);

const tasks = new Map();

/** Run fn(task) in the background. The task reports log lines and progress over the bus. */
function runTask({ label, serverId = null }, fn) {
  const task = {
    id: crypto.randomUUID(), label, serverId, status: 'running', message: '', progress: null, error: null, result: null, startedAt: Date.now(),
  };
  tasks.set(task.id, task);
  const emit = () => bus.emit('event', { type: 'task', task: publicTask(task) });
  let last = 0;
  const api = {
    log(message) { task.message = message; emit(); },
    progress(done, total) {
      task.progress = total ? Math.min(1, done / total) : null;
      const now = Date.now();
      if (now - last > 200 || done === total) { last = now; emit(); }
    },
  };
  emit();
  (async () => {
    try {
      task.result = await fn(api);
      task.status = 'done';
      task.progress = 1;
    } catch (e) {
      task.status = 'failed';
      task.error = e.message || String(e);
      console.error(`[task ${label}]`, e);
    }
    task.endedAt = Date.now();
    emit();
    setTimeout(() => tasks.delete(task.id), 10 * 60e3);
  })();
  return publicTask(task);
}

const publicTask = (t) => ({ id: t.id, label: t.label, serverId: t.serverId, status: t.status, message: t.message, progress: t.progress, error: t.error, result: t.result });
const listTasks = () => [...tasks.values()].map(publicTask);

module.exports = { bus, runTask, listTasks };
