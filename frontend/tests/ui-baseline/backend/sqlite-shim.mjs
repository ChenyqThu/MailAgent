// better-sqlite3 里迁移代码用到的那部分接口。
import { DatabaseSync } from 'node:sqlite'

export default class Database {
  constructor(path) {
    this.db = new DatabaseSync(path)
  }
  pragma(source, options) {
    const rows = this.db.prepare(`PRAGMA ${source}`).all()
    return options?.simple ? Object.values(rows[0] ?? {})[0] : rows
  }
  prepare(sql) {
    return this.db.prepare(sql)
  }
  exec(sql) {
    this.db.exec(sql)
    return this
  }
  transaction(fn) {
    return (...args) => {
      this.db.exec('BEGIN')
      try {
        const result = fn(...args)
        this.db.exec('COMMIT')
        return result
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
  }
  close() {
    this.db.close()
  }
}
