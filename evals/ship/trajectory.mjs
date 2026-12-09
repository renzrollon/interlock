// The process walker lives in lib/run-criteria.mjs, which ships in the package so
// `interlock run-log criteria` and this eval decide the criteria with one function.
export {
  PROCESS_CRITERIA, PROCESS_STATUSES, COMPLETED_REQUIRED_TYPES, HALTING_UNIT_STATUSES, walkTrajectory
} from '../../lib/run-criteria.mjs'
