export const IS_DEV = !!process.env.ELECTRON_RENDERER_URL

export const AUTH_SERVER_PORT = Number(
  process.env.FLAPSTACK_AUTH_SERVER_PORT ?? (IS_DEV ? 21322 : 21321),
)
