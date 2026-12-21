# Third-party notices

The [tuple receiver patch](scripts/tuple-receiver.patch) includes lines from
[pyret-lang’s well-formedness visitor](https://github.com/jpolitz/pyret-lang/blob/1e07ac09de8e0ad548d2c2dda4732e9346b63fcd/lang/src/ts-compiler/src/well-formed.ts#L816).
The patch changes tuple projection to visit the receiver after checking the index.
The build applies this change to a temporary copy and restores the source after compilation.

Copyright 2014 Joe Gibbs Politz and others

The upstream material in this patch is licensed under the
[Apache License, Version 2.0](licenses/Apache-2.0.txt).
The [upstream license notice](licenses/pyret-lang-LICENSE.txt) is reproduced verbatim.
This notice applies to the upstream material only. Dependencies fetched during
setup retain their respective licenses.
