import { Container, getContainer } from '@cloudflare/containers';

interface Env {
  APP_CONTAINER: DurableObjectNamespace<AppContainer>;
  BASE_URL: string;
  CLIENT_ID: string;
  ALLOWED_ORIG: string;
  CLIENT_SECRET: string;
  GATEWAY_SECRET: string;
  JWT_SECRET: string;
}

export class AppContainer extends Container<Env> {
  defaultPort = 4000;
  sleepAfter = '10m';

  constructor(ctx: ConstructorParameters<typeof Container>[0], env: Env) {
    super(ctx, env);

    const vars: Record<string, string | undefined> = {
      BASE_URL: env.BASE_URL,
      CLIENT_ID: env.CLIENT_ID,
      ALLOWED_ORIG: env.ALLOWED_ORIG,
      CLIENT_SECRET: env.CLIENT_SECRET,
      GATEWAY_SECRET: env.GATEWAY_SECRET,
      JWT_SECRET: env.JWT_SECRET,
      RUN_SERVER: 'true',
    };

    this.envVars = Object.fromEntries(
      Object.entries(vars).filter(([, v]) => v !== undefined),
    ) as Record<string, string>;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return getContainer(env.APP_CONTAINER).fetch(request);
  },
};
