import type DefaultClass from 'api-extractor-lib2-test';
import { Lib1Namespace as DirectExternalExport } from 'api-extractor-lib1-test';
import type * as ExternalNamespace from 'api-extractor-lib3-test';
import type { Lib1Class } from 'api-extractor-lib1-test';
import type { Lib1GenericType } from 'api-extractor-lib1-test';
import type { Lib1Interface } from 'api-extractor-lib1-test';
import { Lib2Class } from 'api-extractor-lib2-test';
import { Lib2Interface } from 'api-extractor-lib2-test';
import { Lib3Class } from 'api-extractor-lib3-test';
import type { Lib4Enum } from 'api-extractor-lib4-test';

export { DirectExternalExport }

export declare namespace exportedNamespace {
    export {
        Lib2Interface as NestedAlphaExport,
        Lib3Class as NestedExternalExport
    }
}

/** @internal */
export declare function _internalFunction(value: Lib1Class): void;

/** @alpha */
export declare function overloaded(value: Lib1Class): Lib1Class;

/** @public */
export declare function overloaded(value: string): string;

/**
 * Imports must be retained for emitted references, not according to the imported symbol's release tag.
 * @public
 */
export declare interface PublicApi {
    /** @internal */
    _internalNamed: Lib1Class;
    /** @internal */
    _internalDefault: DefaultClass;
    /** @alpha */
    alphaNamespace: ExternalNamespace.Lib3Class;
    /** @beta */
    betaGeneric: Lib1GenericType<number, string>;
    /** @public */
    publicLessVisible: Lib1Interface;
    /** @public */
    importType: Lib2Class;
    options: UnexportedOptions;
}

/** @public */
declare interface UnexportedOptions {
    mode: Lib4Enum;
}

export { }
