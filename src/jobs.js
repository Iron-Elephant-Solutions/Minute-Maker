const { randomUUID } = require('node:crypto');

class JobManager {
  constructor(onUpdate = () => {}) {
    this.onUpdate = onUpdate;
    this.active = null;
  }

  current() {
    return this.active ? { ...this.active.state } : null;
  }

  start({ eventId, kind }, operation) {
    if (this.active) throw new Error('Another job is already in progress. Wait for it to finish or cancel it.');

    const controller = new AbortController();
    const state = {
      id: randomUUID(),
      eventId,
      kind,
      stage: '',
      percent: null,
      startedAt: new Date().toISOString(),
      etaSeconds: null,
      message: kind === 'minutes' ? 'Preparing minutes...' : 'Preparing transcription...',
    };
    this.active = { state, controller };
    this.publish();

    const update = (patch) => {
      if (!this.active || this.active.state.id !== state.id) return;
      const progress = Number.isFinite(patch.percent)
        ? Math.max(0, Math.min(100, patch.percent))
        : patch.percent;
      Object.assign(state, patch, { percent: progress === undefined ? state.percent : progress });
      state.etaSeconds = this.estimateEta(state.percent, state.startedAt);
      this.publish();
    };

    const promise = Promise.resolve().then(() => operation({ signal: controller.signal, update }));
    return promise.finally(() => {
      if (this.active?.state.id === state.id) {
        this.active = null;
        this.onUpdate(null);
      }
    });
  }

  cancel() {
    if (!this.active) return false;
    this.active.controller.abort();
    this.active.state.message = 'Cancelling...';
    this.publish();
    return true;
  }

  estimateEta(percent, startedAt) {
    if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) return null;
    const elapsedSeconds = (Date.now() - new Date(startedAt).getTime()) / 1000;
    return Math.max(0, Math.round(elapsedSeconds * (100 - percent) / percent));
  }

  publish() {
    this.onUpdate(this.current());
  }
}

module.exports = { JobManager };
