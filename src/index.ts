type Query<out T> = {
	queryKey: unknown[];
	queryFn: () => Promise<T>;
};

type KeyOptions = { key: string };

const querySourceIds = createIdRegistry();
const queryKeyPrefixes = new WeakMap<object, unknown[]>();

type FunctionQueryFactory<Func extends (...args: never[]) => unknown> = (
	...args: Parameters<Func>
) => Query<Awaited<ReturnType<Func>>>;
function query<Func extends (...args: never[]) => unknown>(
	fn: Func,
	options?: KeyOptions,
): FunctionQueryFactory<Func> {
	const queryKeyPrefix = options
		? `ecq.key.func.${options.key}`
		: `ecq.func.${fn.name || "anonymous"}.${querySourceIds.issue(fn)}`;
	const createQuery: FunctionQueryFactory<Func> = (...args) => ({
		queryKey: [queryKeyPrefix, args],
		queryFn: async () => fn(...args) as any,
	});
	queryKeyPrefixes.set(createQuery, [queryKeyPrefix]);
	return createQuery;
}

type ClientQueryFactories<T extends object> = {
	[K in keyof T as T[K] extends object ? K : never]: T[K] extends (...args: never[]) => unknown
		? FunctionQueryFactory<T[K]>
		: T[K] extends object
			? ClientQueryFactories<T[K]>
			: never;
};
function client<ClientObject extends object>(
	clientObject: ClientObject,
	options?: KeyOptions,
): ClientQueryFactories<ClientObject> {
	const queryKeyPrefix = options ? `ecq.key.obj.${options.key}` : getClientKeyPrefix(clientObject);
	return wrapClient(clientObject, [queryKeyPrefix]) as ClientQueryFactories<ClientObject>;
}

function wrapClient(source: object, prefix: unknown[]): object {
	const factories = {};
	queryKeyPrefixes.set(factories, prefix);
	for (const [name, value] of getProperties(source)) {
		const path = [...prefix, name];
		if (typeof value === "function") {
			const createQuery = (...args: unknown[]): Query<unknown> => ({
				queryKey: [...path, args],
				queryFn: async () => value.apply(source, args),
			});
			queryKeyPrefixes.set(createQuery, path);
			Object.defineProperty(factories, name, {
				value: createQuery,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		} else if (value !== null && typeof value === "object") {
			// Wrap only accessed paths so cyclic clients need no eager traversal.
			let nested: object | undefined;
			Object.defineProperty(factories, name, {
				enumerable: true,
				get: () => (nested ??= wrapClient(value, path)),
			});
		}
	}
	return factories;
}

function getClientKeyPrefix(clientObject: object): string {
	let objectName = "object";
	if ("constructor" in clientObject && typeof clientObject.constructor === "function") {
		const ctr = clientObject.constructor;
		if (typeof ctr.name === "string") {
			objectName = ctr.name;
		}
	}
	return `ecq.obj.${objectName}.${querySourceIds.issue(clientObject)}`;
}

function keyOf<Func extends (...args: never[]) => unknown>(
	queryFactory: FunctionQueryFactory<Func>,
): unknown[];
function keyOf<ClientObject extends object>(
	queryClientObject: ClientQueryFactories<ClientObject>,
): unknown[];
function keyOf(queryFactoryOrClient: object): unknown[] {
	const key = queryKeyPrefixes.get(queryFactoryOrClient);
	if (key === undefined) {
		throw new TypeError("keyOf() expects a value returned by ecq.query() or ecq.client()");
	}
	return key;
}

function getProperties(object: object): [string, unknown][] {
	const properties: [string, unknown][] = [];
	const visited = new Set<string>();
	let current: object | null = object;

	while (current !== null && current !== Object.prototype) {
		for (const propertyName of Object.getOwnPropertyNames(current)) {
			if (visited.has(propertyName)) continue;
			visited.add(propertyName);

			const descriptor = Object.getOwnPropertyDescriptor(current, propertyName);
			if (descriptor !== undefined && "value" in descriptor) {
				properties.push([propertyName, descriptor.value]);
			}
		}
		current = Object.getPrototypeOf(current);
	}

	return properties;
}

export const ecq = { query, client, keyOf };

function createIdRegistry() {
	const registry = new WeakMap<object, number>();
	const nextId = createCounter();

	return { issue };

	function issue(source: object) {
		if (registry.has(source)) return registry.get(source);
		const id = nextId();
		registry.set(source, id);
		return id;
	}
}

function createCounter() {
	let current = 0;
	return counter;

	function counter() {
		return current++;
	}
}
