# Third-party notices

The [tuple receiver patch](scripts/tuple-receiver.patch) includes lines from
[pyret-lang’s well-formedness visitor](https://github.com/jpolitz/pyret-lang/blob/0d18e04642e50d7737d8f3c677666822152951f1/lang/src/ts-compiler/src/well-formed.ts#L816-L823).
The patch changes tuple projection to visit the receiver after checking the index.
The build applies this change to a temporary copy and restores the source after compilation.

Copyright 2014 Joe Gibbs Politz and others

The upstream material in this patch is licensed under the
[Apache License, Version 2.0](licenses/Apache-2.0.txt).
The [upstream license notice](licenses/pyret-lang-LICENSE.txt) is reproduced verbatim.
This notice applies to the upstream material only. Dependencies fetched during
setup retain their respective licenses.
