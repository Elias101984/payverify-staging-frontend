import logo from '../assets/payverify-logo.png';

export default function AppLoader({ label = 'Loading PayVerify…' }: { label?: string }) {
  return (
    <div className="pv-app-loader" role="status">
      <div>
        <img src={logo} alt="" />
        <video autoPlay muted loop playsInline aria-hidden="true"
          onPlaying={event => event.currentTarget.classList.add('playing')}
          onError={event => event.currentTarget.classList.remove('playing')}>
          <source src="/payverify-loading.mp4" type="video/mp4" media="(prefers-reduced-motion: no-preference)" />
        </video>
      </div>
      <span>{label}</span>
    </div>
  );
}
