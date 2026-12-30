/** @public */
export declare function getExitMock(): jest.MockInstance<never, [number]>;

/** @public */
export declare interface IMockedProcess {
    readonly exit: jest.Mock<never, [number]>;
    readonly kill: jest.Mock<boolean, [number, string]>;
    readonly env: ReadonlyMap<string, string>;
}

/** @public */
export declare function useFakeTimers(config?: FakeTimersConfig): void;

export { }
