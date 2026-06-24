import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface MemoryEntry {
  id: string;
  key: string;
  content: string;
  timestamp: string;
  type: 'task' | 'fact' | 'preference' | 'job';
  status?: 'pending' | 'active' | 'completed' | 'failed';
}

export class PersistentMemory {
  private dbPath: string;
  private memories: MemoryEntry[] = [];
  public onChange?: (memories: MemoryEntry[]) => void;

  constructor() {
    const dbDir = path.join(os.homedir(), '.yuri');
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    this.dbPath = path.join(dbDir, 'memory.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.dbPath)) {
        const data = fs.readFileSync(this.dbPath, 'utf8');
        this.memories = JSON.parse(data);
      }
    } catch (e) {
      console.error('Failed to load persistent memory:', e);
      this.memories = [];
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.dbPath, JSON.stringify(this.memories, null, 2), 'utf8');
      if (this.onChange) {
        this.onChange([...this.memories]);
      }
    } catch (e) {
      console.error('Failed to save persistent memory:', e);
    }
  }

  public addMemory(key: string, content: string, type: MemoryEntry['type'], status?: MemoryEntry['status']): MemoryEntry {
    const entry: MemoryEntry = {
      id: crypto.randomUUID(),
      key,
      content,
      timestamp: new Date().toISOString(),
      type,
      status: status || (type === 'job' || type === 'task' ? 'pending' : undefined),
    };
    this.memories.push(entry);
    this.save();
    return entry;
  }

  public getMemories(type?: MemoryEntry['type']): MemoryEntry[] {
    if (type) {
      return this.memories.filter(m => m.type === type);
    }
    return [...this.memories];
  }

  public updateStatus(id: string, status: MemoryEntry['status']): boolean {
    const mem = this.memories.find(m => m.id === id);
    if (mem) {
      mem.status = status;
      this.save();
      return true;
    }
    return false;
  }

  public deleteMemory(id: string): boolean {
    const initialLength = this.memories.length;
    this.memories = this.memories.filter(m => m.id !== id);
    if (this.memories.length !== initialLength) {
      this.save();
      return true;
    }
    return false;
  }
}

export const persistentMemory = new PersistentMemory();
