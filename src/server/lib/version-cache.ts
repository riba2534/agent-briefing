/**
 * 按 (page_id, version) 缓存在进程内的结果，每个 Db 一份。page_versions 只插入、不修改，同一版算出来的东西永远不变，
 * 缓存不需要失效；只设一个条数上限，满了丢掉最早放进去的。已有的条目直接覆盖（发布的事务回滚后，同一版本号可能再发一次）。
 */
import type { Db } from '../db/db';

export class VersionCache<V> {
  private readonly caches = new WeakMap<Db, Map<string, V>>();

  constructor(readonly max: number) {}

  private of(db: Db): Map<string, V> {
    let cache = this.caches.get(db);
    if (!cache) {
      cache = new Map();
      this.caches.set(db, cache);
    }
    return cache;
  }

  has(db: Db, pageId: string, version: number): boolean {
    return this.of(db).has(`${pageId}#${version}`);
  }

  get(db: Db, pageId: string, version: number): V | undefined {
    return this.of(db).get(`${pageId}#${version}`);
  }

  set(db: Db, pageId: string, version: number, value: V): void {
    const cache = this.of(db);
    const key = `${pageId}#${version}`;
    if (!cache.has(key) && cache.size >= this.max) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, value);
  }

  /** 测试用。 */
  clear(db: Db): void {
    this.of(db).clear();
  }

  /** 测试用。 */
  size(db: Db): number {
    return this.of(db).size;
  }
}
