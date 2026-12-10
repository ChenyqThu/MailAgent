/** 输入框下方的校验说明。输入框要同时设 aria-invalid 和 aria-describedby。 */
export function FieldError({
  id,
  message
}: {
  id: string
  message: string | null
}): React.ReactElement | null {
  if (message === null) return null
  return (
    <p id={id} role="alert" className="mt-1 text-aux text-fail">
      {message}
    </p>
  )
}
