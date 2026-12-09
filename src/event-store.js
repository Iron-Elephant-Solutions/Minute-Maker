const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');

class EventStore {
  constructor(databasePath) {
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        organizer TEXT NOT NULL DEFAULT '',
        agenda TEXT NOT NULL DEFAULT '',
        source_video_path TEXT,
        audio_path TEXT,
        output_directory TEXT NOT NULL,
        transcript TEXT NOT NULL DEFAULT '',
        minutes_html TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_occurred_at_idx ON events(occurred_at DESC);
      CREATE INDEX IF NOT EXISTS events_updated_at_idx ON events(updated_at DESC);
    `);
    this.addColumn('agenda_path', 'TEXT');
    this.addColumn('transcript_approved', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('workflow_stage', "TEXT NOT NULL DEFAULT 'details'");
  }

  addColumn(name, definition) {
    const columns = this.database.prepare('PRAGMA table_info(events)').all();
    if (!columns.some((column) => column.name === name)) {
      this.database.exec(`ALTER TABLE events ADD COLUMN ${name} ${definition}`);
    }
  }

  create(event) {
    const now = new Date().toISOString();
    const record = {
      id: event.id ?? randomUUID(),
      name: event.name.trim(),
      occurred_at: event.occurredAt,
      location: event.location?.trim() ?? '',
      organizer: event.organizer?.trim() ?? '',
      agenda: event.agenda?.trim() ?? '',
      source_video_path: event.sourceVideoPath ?? null,
      audio_path: event.audioPath ?? null,
      output_directory: event.outputDirectory,
      transcript: event.transcript ?? '',
      minutes_html: event.minutesHtml ?? '',
      agenda_path: event.agendaPath ?? null,
      transcript_approved: event.transcriptApproved ? 1 : 0,
      workflow_stage: event.workflowStage ?? 'details',
      created_at: now,
      updated_at: now,
    };
    if (!record.name) throw new Error('Event name is required.');
    if (!record.occurred_at) throw new Error('Event date and time are required.');

    this.database.prepare(`
      INSERT INTO events (
        id, name, occurred_at, location, organizer, agenda, source_video_path,
        audio_path, output_directory, transcript, minutes_html, agenda_path,
        transcript_approved, workflow_stage, created_at, updated_at
      ) VALUES (
        @id, @name, @occurred_at, @location, @organizer, @agenda, @source_video_path,
        @audio_path, @output_directory, @transcript, @minutes_html, @agenda_path,
        @transcript_approved, @workflow_stage, @created_at, @updated_at
      )
    `).run(record);
    return this.get(record.id);
  }

  get(id) {
    return this.database.prepare('SELECT * FROM events WHERE id = ?').get(id) ?? null;
  }

  list(options = {}) {
    const { search = '', limit = 500 } = typeof options === 'number' ? { limit: options } : options;
    const query = String(search).trim();
    const where = query ? 'WHERE name LIKE @search OR location LIKE @search' : '';
    return this.database.prepare(`
      SELECT id, name, occurred_at, location, updated_at, workflow_stage,
        transcript_approved,
        length(agenda) > 0 AS has_agenda,
        length(transcript) > 0 AS has_transcript,
        length(minutes_html) > 0 AS has_minutes
      FROM events
      ${where}
      ORDER BY occurred_at DESC, updated_at DESC
      LIMIT @limit
    `).all({
      ...(query ? { search: `%${query}%` } : {}),
      limit: Math.max(1, Math.min(Number(limit) || 500, 500)),
    });
  }

  count() {
    return this.database.prepare('SELECT COUNT(*) AS total FROM events').get().total;
  }

  getByOutputDirectory(outputDirectory) {
    return this.database.prepare('SELECT * FROM events WHERE output_directory = ?').get(outputDirectory) ?? null;
  }

  updateTranscript(outputDirectory, transcript) {
    return this.updateByOutputDirectory(outputDirectory, { transcript, transcript_approved: 0, workflow_stage: 'review' });
  }

  approveTranscript(outputDirectory) {
    return this.updateByOutputDirectory(outputDirectory, { transcript_approved: 1, workflow_stage: 'minutes' });
  }

  updateAgenda(outputDirectory, agenda, agendaPath = null) {
    return this.updateByOutputDirectory(outputDirectory, { agenda, agenda_path: agendaPath, workflow_stage: 'video' });
  }

  updateMedia(outputDirectory, sourceVideoPath, audioPath = null) {
    return this.updateByOutputDirectory(outputDirectory, { source_video_path: sourceVideoPath, audio_path: audioPath });
  }

  updateMinutes(outputDirectory, minutesHtml) {
    return this.updateByOutputDirectory(outputDirectory, { minutes_html: minutesHtml });
  }

  skipAgenda(id) {
    const event = this.get(id);
    if (!event) return null;
    return this.updateByOutputDirectory(event.output_directory, { workflow_stage: 'video' });
  }

  duplicate(id, overrides) {
    const event = this.get(id);
    if (!event) return null;
    return this.create({
      id: overrides.id,
      name: overrides.name,
      occurredAt: event.occurred_at,
      location: event.location,
      organizer: event.organizer,
      agenda: event.agenda,
      agendaPath: event.agenda_path,
      outputDirectory: overrides.outputDirectory,
      workflowStage: event.agenda ? 'video' : 'agenda',
    });
  }

  delete(id) {
    const event = this.get(id);
    if (!event) return null;
    this.database.prepare('DELETE FROM events WHERE id = ?').run(id);
    return event;
  }

  updateDetails(outputDirectory, event) {
    const updates = {
      name: event.name.trim(),
      occurred_at: event.occurredAt,
      location: event.location?.trim() ?? '',
      organizer: event.organizer?.trim() ?? '',
    };
    if (typeof event.agenda === 'string') {
      updates.agenda = event.agenda.trim();
    }
    return this.updateByOutputDirectory(outputDirectory, updates);
  }

  updateByOutputDirectory(outputDirectory, updates) {
    const columns = Object.keys(updates);
    if (columns.length === 0) return null;
    const assignments = columns.map((column) => `${column} = @${column}`).join(', ');
    const values = {
      ...updates,
      output_directory: outputDirectory,
      updated_at: new Date().toISOString(),
    };
    this.database.prepare(`
      UPDATE events
      SET ${assignments}, updated_at = @updated_at
      WHERE output_directory = @output_directory
    `).run(values);
    return this.database.prepare('SELECT * FROM events WHERE output_directory = ?').get(outputDirectory) ?? null;
  }

  close() {
    this.database.close();
  }
}

module.exports = { EventStore };
