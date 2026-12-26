import { useRef } from 'react';
import { buttons, networks as copy, rememberedNetworksNote } from '../state/adminCopy.js';
import { environmentLabel, operatorName } from '../state/healthFormat.js';
import { useRememberedNetworks } from '../state/useRememberedNetworks.js';
import { Button } from './Button.jsx';
import Meta from './Meta.jsx';

/** Admin Playback: the answers to "Where are you watching?" this browser holds, one row per network, each with Forget. */
export default function RememberedNetworksPanel() {
  const { networks, failed, forget } = useRememberedNetworks();
  const heading = useRef(null);
  // The Forget button that had focus leaves with its row: focus goes to the card's own heading.
  const onForget = (operator) => {
    if (forget(operator)) heading.current?.focus();
  };
  return (
    <section className="admin__group" aria-labelledby="admin-networks-title">
      <div className="admin__group-head">
        <h2 id="admin-networks-title" className="admin__group-title" ref={heading} tabIndex={-1}>
          {copy.title}
        </h2>
        <span className="admin__why">{copy.why}</span>
      </div>
      {networks.length === 0 ? (
        <p className="admin__text admin__group-body">{copy.empty}</p>
      ) : (
        <>
          <ul className="admin__row-list" aria-label={copy.title}>
            {networks.map(({ operator, environment }) => {
              const name = operatorName(operator) ?? operator;
              return (
                <li key={operator} className="admin__row">
                  <div className="admin__row-text">
                    <Meta
                      as="p"
                      className="admin__row-title"
                      parts={[environmentLabel(environment), name]}
                    />
                  </div>
                  <div className="admin__row-actions">
                    <Button
                      aria-label={`${buttons.forget.label} ${name}`}
                      onClick={() => onForget(operator)}
                    >
                      {buttons.forget.label}
                    </Button>
                  </div>
                  {failed === operator ? (
                    <p className="admin__problem" role="alert">
                      {copy.forgetFailed}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="admin__group-body">
            <p className="admin__notice">{rememberedNetworksNote}</p>
          </div>
        </>
      )}
    </section>
  );
}
