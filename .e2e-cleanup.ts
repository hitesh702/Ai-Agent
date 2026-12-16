// Standalone cleanup cannot prove ownership of a previous test run.
throw new Error("Standalone cleanup disabled. The disposable MongoDB launcher removes its own data.");
