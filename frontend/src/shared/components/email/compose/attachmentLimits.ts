export const MAX_ATTACHMENT_MB = 20

/** 一封信的附件总量上限，单个文件也不能超过它。与服务端 MAX_COMPOSE_ATTACH_BYTES
 *  （src/services/mail_write.py）一致；前端先拦，服务端复核。 */
export const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024
