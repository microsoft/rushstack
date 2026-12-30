declare namespace classNamespace {
    export {
        default_4 as default
    }
}
export { classNamespace }

/** @public */
declare function default_2(): void;
export default default_2;

/** @public */
declare function default_3(foo: string): string;

/** @public */
declare class default_4<T> {
    member: T;
}

declare namespace functionNamespace {
    export {
        default_3 as default
    }
}
export { functionNamespace }

/** @public */
export declare abstract class RenamedClass {
    abstract member: string;
}

/** @public */
export declare function renamedFunction<T>(x: T): T;

/** @public */
export declare function renamedFunction(x: string, y: string): string;

export { }
