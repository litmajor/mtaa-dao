export function redisUnavailableIsFatal(environment: {
  nodeEnv?: string;
  deploymentEnv?: string;
}): boolean {
  return environment.nodeEnv === 'production' || environment.deploymentEnv === 'production';
}
