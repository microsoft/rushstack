import { 'module.exports' as moduleExports } from 'api-extractor-lib2-test/lib/literalNames';
import { 'number' as _number } from 'api-extractor-lib2-test/lib/literalNames';

/** @internal */
declare class A {
}
export { A as B }
export { A as C }

/** @public */
declare const directValue = 17;
export { directValue as "direct.name" }

/** @public */
declare const foo = "bar";
export { foo as "module.exports" }

/** @public */
export declare type FooValue = typeof foo;

/** @public */
declare const importedValue = 19;
export { importedValue as "imported.name" }

/** @public */
declare class Local {
}
export { Local as string }

export { moduleExports as "external.literal" }

export { _number as symbol }

/** @public */
export declare const ordinaryBarrel = 23;

/** @public */
export declare class Public {
}

/** @public */
export declare type PublicType = _number;

/** @public */
declare class X {
}
export { X }
export { X as "X\"Y" }
export { X as Y }
export { X as 𐐀 }

export { }
