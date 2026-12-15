import type { AgentAudioFormat, AgentAudioReporter, AgentAudioSink } from '../../src/types/interaction-helpers';

/** A sink that records every call, and lets a test report positions through its reporter. */
export class FakeAudioSink implements AgentAudioSink {
  calls: (string | [string, number] | [string, number, number])[] = [];
  reporter: AgentAudioReporter | null = null;
  format: AgentAudioFormat | null = null;

  attach(reporter: AgentAudioReporter, format: AgentAudioFormat): void {
    this.reporter = reporter;
    this.format = format;
    this.calls.push('attach');
  }

  start(output_index: number): void {
    this.calls.push(['start', output_index]);
  }

  write(output_index: number, audio: Uint8Array): void {
    this.calls.push(['write', output_index, audio.byteLength]);
  }

  end(output_index: number): void {
    this.calls.push(['end', output_index]);
  }

  cancel(output_index: number): void {
    this.calls.push(['cancel', output_index]);
  }

  detach(): void {
    this.calls.push('detach');
  }

  progress(output_index: number, played_s: number): void {
    this.reporter!.progress(output_index, played_s);
  }

  finished(output_index: number, played_s: number, how: 'played' | 'cancelled' = 'played'): void {
    this.reporter!.finished(output_index, played_s, how);
  }
}
