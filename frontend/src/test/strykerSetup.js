import { configure } from '@testing-library/react';

// Under Stryker's instrumentation a screen takes several times longer to settle: wait 15 s, not setup.js's 5 s.
configure({ asyncUtilTimeout: 15000 });
