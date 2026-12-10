import { describe, expect, it } from 'vitest';
import type { LogLineEntry } from '../types';
import { filterLogLines } from './AdminLogsTab';

const line = (lineNo: number, level: LogLineEntry['level'], text: string) => ({ lineNo, level, text }) as LogLineEntry;

describe('filterLogLines', () => {
  const lines = [line(1, 'ERROR', 'SCRIPTING: bad thing'), line(2, 'WARN', 'Low FPS'), line(3, 'INFO', 'Mission loaded')];
  it('filters by level and by text, case-insensitively', () => {
    expect(filterLogLines(lines, 'ALL', '').map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(filterLogLines(lines, 'WARN', '').map((l) => l.lineNo)).toEqual([2]);
    expect(filterLogLines(lines, 'ALL', '  MISSION ').map((l) => l.lineNo)).toEqual([3]);
    expect(filterLogLines(lines, 'ERROR', 'fps')).toEqual([]);
  });
});
