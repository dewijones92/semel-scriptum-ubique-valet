const IS_TEST = /(?:^|\/)(?:\w*Test|tests?|testFixtures|__tests__)\/|(?:^|\/)test_[^/]*$|(?:\.test|\.spec|_test|Test)\.\w+$/;

export const NOT_TESTS = ['*Test/**', 'test/**', 'tests/**', 'testFixtures/**', '__tests__/**', 'test_*', '*.test.*', '*.spec.*', '*_test.*', '*Test.*'].map((path) => `:(exclude,glob)**/${path}`);

export const isTest = (path) => IS_TEST.test(path);
