// Diagnostic coefficients only. No primary training or phase signal.
export const task={
  schema:'hector.task/02.1',status:'diagnostic',hz:240,controlHz:30,duration:30,speed:.35,
  trackingCost:{effort:.10,work:.05,deficit:.50}, rise:.04,fall:.08,
  ambient:3,bulk:48,conductance:5.4,deadSpace:.009,hysteresis:.0005,
  basal:.010,effort:.006,work:.0015,reserveSeconds:5,minimumStrength:.20,
};
