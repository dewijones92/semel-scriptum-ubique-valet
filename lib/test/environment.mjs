export function rememberEnvironment() {
  const before = { ...process.env };
  return function restore() {
    for (const name of Object.keys(process.env)) if (!Object.hasOwn(before, name)) delete process.env[name];
    Object.assign(process.env, before);
  };
}
