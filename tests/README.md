# Tests

This directory will hold semantic, conformance, correctness, and integration tests once they can be linked to a reviewed specification rule. A passing test demonstrates only the property it exercises.

The reference-CPU prototype carries its own checks today, because there is no normative rule to cite yet:

```sh
cd prototypes/reference-cpu
npm test
```

Those tests show that the interpreter, the scalar lowering, and the textbook oracles agree, and that the race and publish-conflict examples are rejected. They do not certify the Metis Abstract Machine.
