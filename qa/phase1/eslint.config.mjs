export default [{
    files: ['**/*.js','**/*.mjs'],
    rules: {
        'no-unreachable':'error', 'no-unused-vars':'error', 'no-dupe-keys':'error',
        'no-dupe-args':'error', 'no-constant-binary-expression':'error',
        'no-async-promise-executor':'error','no-unsafe-finally':'error'
    }
}];
