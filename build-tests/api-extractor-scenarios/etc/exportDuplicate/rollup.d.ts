/** @internal */
declare class A {
}
export { A as B }
export { A as C }

/** @public */
declare const foo = "bar";
export { foo as "module.exports" }

/** @public */
export declare class Public {
}

/** @public */
declare class X {
}
export { X }
export { X as "X\"Y" }
export { X as Y }
export { X as 𐐀 }

export { }
