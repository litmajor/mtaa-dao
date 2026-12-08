import { logSingletonCreation } from './singletonVerifier';

class SingletonRegistry {
  private readonly instances = new Map<string, unknown>();

  get<T>(name: string, factory: () => T): T {
    const existing = this.instances.get(name);
    if (existing !== undefined) return existing as T;

    const instance = factory();
    this.instances.set(name, instance);
    logSingletonCreation(name);
    return instance;
  }

  getExisting<T>(name: string): T | undefined {
    return this.instances.get(name) as T | undefined;
  }

  register<T>(name: string, instance: T): T {
    const existing = this.instances.get(name);
    if (existing !== undefined && existing !== instance) {
      throw new Error(`Singleton "${name}" is already registered with a different instance`);
    }

    if (existing === undefined) {
      this.instances.set(name, instance);
      logSingletonCreation(name);
    }

    return instance;
  }

  delete(name: string): void {
    this.instances.delete(name);
  }
}

export const singletonRegistry = new SingletonRegistry();
