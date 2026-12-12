import * as modules from "node:module";

// Limit replacements to the exact test URL, including its unique query.
let fixture;
export function initialize(data) { fixture = data; }
export function resolve(specifier, context, next) {
  if (context.parentURL === fixture.parent && Object.hasOwn(fixture.sources, specifier))
    return {url:"data:text/javascript," + encodeURIComponent(fixture.sources[specifier]), shortCircuit:true};
  return next(specifier, context);
}

export async function importFixture(parent, sources) {
  const data = {parent: parent.href, sources};
  if (!modules.registerHooks) {
    // Earlier Node 22 has only the asynchronous loader API.
    modules.register(import.meta.url, {data});
    return import(parent.href);
  }
  initialize(data);
  const hooks = modules.registerHooks({resolve});
  try { return await import(parent.href); }
  finally { hooks.deregister(); }
}
